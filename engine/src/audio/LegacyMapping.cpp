#include "SampleImport.h"
#include "BankChunks.h"
#include <algorithm>

namespace reidom::audio::samples {
namespace {
using namespace riff;
String label(Bytes field) {
    if(field.empty()) return {};
    auto end=std::find(field.begin(),field.end(),0);
    return String::fromUTF8(reinterpret_cast<const char*>(field.data()),static_cast<int>(end-field.begin()));
}
template<class Visit>
void lists(Bytes bytes,Visit visit) {
    size_t offset=0;
    while(!bytes.empty()) {
        if(bytes.size()<8) throw String("Truncated DLS chunk");
        size_t length=u32(bytes,4),step=8+length+(length&1);
        if(step>bytes.size()) throw String("Invalid DLS chunk length");
        if(is(bytes,"LIST") && length>=4) visit(bytes.subspan(8,4),bytes.subspan(12,length-4),offset);
        offset+=step;
        bytes=bytes.subspan(step);
    }
}
Block pcmWave(Bytes wave) {
    if(!chunk(wave,"ewav").empty()) throw String("Compressed GIG samples are unsupported");
    const auto fmt=chunk(wave,"fmt "), audio=chunk(wave,"data");
    if(fmt.size()<16 || u16(fmt,0)!=1 || audio.empty()) throw String("Expected DLS PCM waveform");
    juce::MemoryOutputStream out;
    out.write("RIFF",4); out.writeInt(0); out.write("WAVE",4);
    for(auto [tag,b]:{std::pair{"fmt ",fmt},std::pair{"data",audio}}) {
        out.write(tag,4); out.writeInt(static_cast<int>(b.size())); out.write(b.data(),b.size());
        if(b.size()%2) out.writeByte(0);
    }
    out.setPosition(4); out.writeInt(static_cast<int>(out.getDataSize()-8));
    return out.getMemoryBlock();
}
} // namespace

Zones readDls(const Block& input,std::map<String,Block>& waves) {
    const Bytes bytes(static_cast<const unsigned char*>(input.getData()),input.getSize());
    if(bytes.size()<12 || !is(bytes,"RIFF") || u32(bytes,4)!=bytes.size()-8 || !is(bytes.subspan(8),"DLS "))
        throw String("Invalid DLS/GIG header");
    auto top=bytes.subspan(12),pool=chunk(top,"ptbl");
    if(pool.size()<8 || u32(pool,0)!=8 || u32(pool,4)>8192 || pool.size()!=8+4*u32(pool,4))
        throw String("Invalid DLS wave pool");
    std::map<size_t,Bytes> offsets;
    lists(chunk(top,"LIST","wvpl"),[&](Bytes type,Bytes wave,size_t pos) {
        if(offsets.size()>=8192) throw String("Too many DLS waves");
        if(is(type,"wave")) offsets.emplace(pos,wave);
    });
    Zones zones;
    std::map<int,bool> programs;
    lists(chunk(top,"LIST","lins"),[&](Bytes type,Bytes instrument,size_t) {
        if(!is(type,"ins ")) return;
        auto header=chunk(instrument,"insh");
        if(header.size()<12 || u32(header,8)>127) throw String("Invalid DLS instrument");
        auto bank=u32(header,4);
        if((bank&0x7fffff80u)!=0) throw String("Unsupported DLS bank number");
        int code=static_cast<int>((bank&0x80000000u?128u:bank)*128+u32(header,8));
        if(!programs.emplace(code,true).second) throw String("Duplicate DLS program");
        auto info=chunk(chunk(instrument,"LIST","INFO"),"INAM");
        auto title=label(info.first(std::min<size_t>(80,info.size())));
        lists(chunk(instrument,"LIST","lrgn"),[&](Bytes kind,Bytes region,size_t) {
            if(!is(kind,"rgn ") && !is(kind,"rgn2")) return;
            auto range=chunk(region,"rgnh"),link=chunk(region,"wlnk"),dimensions=chunk(region,"3lnk");
            if(!dimensions.empty() && (dimensions.size()<4 || u32(dimensions,0)>1))
                throw String("Multi-dimensional GIG regions are unsupported");
            if(range.size()<12 || link.size()<12 || u32(link,8)>=u32(pool,4) || zones.size()>=4096)
                throw String("Invalid DLS region");
            auto offset=u32(pool,8+4*u32(link,8));
            auto found=offsets.find(offset);
            if(found==offsets.end()) throw String("DLS wave is missing");
            Zone z;
            z.label=title; z.program=code;
            z.low=u16(range,0); z.high=u16(range,2); z.soft=u16(range,4); z.loud=u16(range,6);
            z.path=String(static_cast<int>(offset))+".wav";
            if(!waves.contains(z.path)) waves.emplace(z.path,pcmWave(found->second));
            auto ws=chunk(region,"wsmp");
            if(ws.empty()) ws=chunk(found->second,"wsmp");
            if(!ws.empty()) {
                if(ws.size()<20 || u32(ws,0)!=20 || u32(ws,16)>1) throw String("Invalid DLS tuning");
                z.root=u16(ws,4); z.tune=s16(ws,6);
                z.db=std::bit_cast<int32_t>(u32(ws,8))/655360.0;
                if(u32(ws,16)) {
                    if(ws.size()<36 || u32(ws,24)!=0 || u32(ws,28)>limit || u32(ws,32)>limit)
                        throw String("Invalid DLS loop");
                    z.loopStart=static_cast<int>(u32(ws,28));
                    z.loopEnd=z.loopStart+static_cast<int>(u32(ws,32));
                }
            }
            zones.push_back(z);
        });
    });
    std::stable_sort(zones.begin(),zones.end(),[](auto& a,auto& b){return a.program<b.program;});
    return zones;
}

Zones readExs(const Block& input) {
    Bytes data(static_cast<const unsigned char*>(input.getData()),input.getSize());
    Zones zones;
    std::vector<unsigned> indexes;
    std::vector<String> names;
    while(!data.empty()) {
        if(data.size()<84 || (!is(data.subspan(16),"TBOS") && !is(data.subspan(16),"JBOS")))
            throw String("Expected little-endian EXS24 chunks");
        const auto size=u16(data,4)&32767u;
        if(size>data.size()-84) throw String("Truncated EXS24 file");
        auto body=data.subspan(84,size);
        const auto kind=data[3]&15;
        if(kind==1) {
            if(size<96 || zones.size()>=4096 || (body[0]&4) || u32(body,12) || body[34])
                throw String("Unsupported EXS24 region or playback mode");
            Zone z;
            z.root=body[1]; z.tune=std::bit_cast<int8_t>(body[2]);
            z.db=std::bit_cast<int8_t>(body[4]);
            z.low=body[6]; z.high=body[7];
            if(body[0]&2) z.scale=0;
            if(body[0]&8) {z.soft=body[9];z.loud=body[10];}
            if(body[33]&1) {
                if(u32(body,20)>limit || u32(body,24)>limit) throw String("Invalid EXS24 loop");
                z.loopStart=static_cast<int>(u32(body,20));
                z.loopEnd=static_cast<int>(u32(body,24));
            }
            indexes.push_back(u32(body,92));
            zones.push_back(z);
        } else if(kind==3) {
            if(names.size()>=4096) throw String("Too many EXS24 samples");
            auto file=size>=592?label(body.subspan(336,256)):String{};
            if(file.isEmpty()) file=label(data.subspan(20,64));
            // Never resolve an original machine's absolute sample directory.
            names.push_back(file);
        }
        data=data.subspan(84+size);
    }
    for(size_t i=0;i<zones.size();++i) {
        if(indexes[i]>=names.size()) throw String("Missing EXS24 sample");
        zones[i].path=names[indexes[i]];
    }
    return zones;
}
} // namespace reidom::audio::samples
