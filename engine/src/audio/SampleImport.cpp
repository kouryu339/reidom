#include "SampleImport.h"
#include "BankChunks.h"
#include <algorithm>
#include <cmath>
#include <filesystem>

namespace reidom::audio::samples {
using Stream = juce::MemoryOutputStream;

std::unique_ptr<juce::AudioFormatReader> openAudio(const void* data, size_t size, bool vorbis) {
    juce::AudioFormatManager formats;
    if (vorbis) formats.registerFormat(new juce::OggVorbisAudioFormat(), false);
    else {
        formats.registerFormat(new juce::WavAudioFormat(), false);
        formats.registerFormat(new juce::AiffAudioFormat(), false);
        formats.registerFormat(new juce::FlacAudioFormat(), false);
    }
    return std::unique_ptr<juce::AudioFormatReader>(formats.createReaderFor(
        std::make_unique<juce::MemoryInputStream>(data, size, false)));
}

namespace {
void pad(juce::OutputStream& out, size_t n) { out.writeRepeatedByte(0,n); }
void name(Stream& out, const String& label) {
    auto shortName=label.substring(0, 19);
    while (shortName.getNumBytesAsUTF8()>19) shortName=shortName.dropLastCharacters(1);
    const auto len=shortName.getNumBytesAsUTF8();
    out.write(shortName.toRawUTF8(),len);
    pad(out,20-len);
}
void chunk(juce::OutputStream& out, const char* id, const Stream& data) {
    out.write(id,4);
    out.writeInt(static_cast<int>(data.getDataSize()));
    out.write(data.getData(),data.getDataSize());
    if (data.getDataSize()%2) pad(out,1);
}

// Import-time conversion only. Playback, library integrity and RAM accounting
// use the existing SF2 loader and do not depend on the original directory.
struct Sample { int start, end, rate, right; };
Sample decode(juce::OutputStream& pcm, const void* data, size_t bytes, bool vorbis=false,
              juce::int64 origin=0, size_t capacity=limit) {
    const auto used=static_cast<size_t>(pcm.getPosition()-origin);
    if(used>=capacity) throw String("Decoded bank exceeds size limit");
    const auto remaining=std::min(capacity-used,limit);
    auto reader=openAudio(data,bytes,vorbis);
    if (!reader || reader->numChannels<1 || reader->numChannels>2 ||
        !(reader->sampleRate>=400 && reader->sampleRate<=192000) ||
        reader->lengthInSamples<2 || reader->lengthInSamples>static_cast<juce::int64>(remaining/2)-46)
        throw String("Invalid sample or decoded size limit exceeded");
    const auto start=static_cast<int>(used/2);
    const auto count=static_cast<int>(reader->lengthInSamples);
    const bool stereo=reader->numChannels==2;
    if(stereo && static_cast<size_t>(count)*4+92>remaining) throw String("Stereo sample exceeds bank limit");
    // Write complete planar blocks instead of one virtual call per PCM frame.
    // Keep channel order and rounding identical to the legacy bank encoder.
    std::vector<juce::uint16> channel(stereo?static_cast<size_t>(count):0);
    std::array<juce::uint16,8192> block;
    juce::AudioBuffer<float> buffer(2,8192);
    for (int pos=0;pos<count;pos+=8192) {
        const int n=std::min(count-pos,8192);
        if (!reader->read(&buffer,0,n,pos,true,true)) throw String("Cannot decode sample");
        auto left=buffer.getReadPointer(0);
        auto right=reader->numChannels==2?buffer.getReadPointer(1):left;
        for(int i=0;i<n;++i) {
            const double v=stereo ? left[i] : (double(left[i])+right[i])*0.5;
            if(!std::isfinite(right[i])) throw String("Non-finite sample");
            if(stereo) channel[pos+i]=juce::ByteOrder::swapIfBigEndian(
                static_cast<juce::uint16>(static_cast<short>(std::clamp(right[i]*32768.f,-32768.f,32767.f))));
            if(!std::isfinite(v)) throw String("Non-finite sample");
            block[i]=juce::ByteOrder::swapIfBigEndian(
                static_cast<juce::uint16>(static_cast<short>(std::clamp(v*32768.0,-32768.0,32767.0))));
        }
        if(!pcm.write(block.data(),static_cast<size_t>(n)*2)) throw String("Cannot write sample block");
    }
    if(stereo && !pcm.write(channel.data(),channel.size()*2)) throw String("Cannot write right channel");
    pad(pcm,92);
    return {start,start+count,static_cast<int>(reader->sampleRate),stereo?count:0};
}

String relative(String path) {
    path=path.replaceCharacter('\\','/');
    if (path.isEmpty() || path.length()>512 || path.startsWithChar('/') || path.containsChar(':'))
        throw String("Expected a relative sample path");
    juce::StringArray parts;
    for(auto part:juce::StringArray::fromTokens(path,"/","")) {
        if(part=="." || part.isEmpty()) continue;
        if(part.endsWithChar('.') || part.endsWithChar(' ')) throw String("Unsafe sample path");
        parts.add(part);
    }
    return parts.joinIntoString("/");
}

struct Source {
    juce::File folder;
    std::unique_ptr<juce::ZipFile> zip;
    String prefix;
    size_t budget=limit;
    std::map<String,Block> waves;
    Block read(String path, size_t maxBytes) {
        path=relative(path);
        maxBytes=std::min(maxBytes,budget);
        std::unique_ptr<juce::InputStream> input;
        if(zip) {
            const auto* e=zip->getEntry(prefix+path);
            if(e && !e->isSymbolicLink && e->uncompressedSize>0 && e->uncompressedSize<=static_cast<juce::int64>(maxBytes)) {
                maxBytes=static_cast<size_t>(e->uncompressedSize);
                input.reset(zip->createStreamForEntry(*e));
            }
        } else {
            auto f=folder;
            for(const auto& part:juce::StringArray::fromTokens(path,"/","")) {
                f=f.getChildFile(part);
                if(f.isSymbolicLink()) throw String("Linked samples are not supported");
            }
            std::error_code ec;
            const auto base=std::filesystem::canonical(folder.getFullPathName().toWideCharPointer(),ec);
            if(ec) throw String("Cannot resolve sample folder");
            const auto resolved=std::filesystem::canonical(f.getFullPathName().toWideCharPointer(),ec);
            if(ec || !juce::File(String(resolved.wstring().c_str())).isAChildOf(juce::File(String(base.wstring().c_str()))))
                throw String("Missing sample or outside instrument folder: ")+path;
            if(f.getSize()>static_cast<juce::int64>(budget))
                throw String("Total source byte budget exceeded at: ")+path;
            if(f.existsAsFile() && f.getSize()>0 && f.getSize()<=static_cast<juce::int64>(maxBytes))
                input=f.createInputStream();
        }
        Block b;
        if(!input || !input->readIntoMemoryBlock(b,maxBytes+1) || b.getSize()>maxBytes || (zip && b.getSize()!=maxBytes))
            throw String("Missing or oversized instrument resource: ")+path;
        budget-=b.getSize();
        return b;
    }
};

String mapText(const Block& doc) {
    if(!doc.getSize() || std::memchr(doc.getData(),0,doc.getSize()) ||
       !juce::CharPointer_UTF8::isValidString(static_cast<const char*>(doc.getData()),static_cast<int>(doc.getSize())))
        throw String("Expected a UTF-8 sample map");
    return String::createStringFromData(doc.getData(),static_cast<int>(doc.getSize()));
}

// Textual inclusion: headers and their inherited opcodes survive file boundaries.
struct SfzIncludes {
    Source& source;
    juce::StringArray stack;
    size_t remaining=1024*1024;
    int files=0;
    Stream expanded;

    void append(const String& path,const Block& doc) {
        if(stack.contains(path,true)) throw String("Recursive SFZ include: ")+path;
        if(++files>256 || stack.size()>=16 || doc.getSize()>remaining)
            throw String("SFZ include limit exceeded (16 levels, 256 files, 1 MiB)");
        remaining-=doc.getSize();
        stack.add(path);
        const auto dir=path.substring(0,path.lastIndexOfChar('/')+1);
        for(const auto& line:juce::StringArray::fromLines(mapText(doc))) {
            auto directive=line.upToFirstOccurrenceOf("//",false,false).trim();
            if(!directive.startsWith("#include")) {
                expanded<<line<<'\n';
                continue;
            }
            auto arg=directive.substring(8).trim();
            if(!arg.startsWithChar('"') || !arg.endsWithChar('"') || arg.length()<3 ||
               arg.substring(1,arg.length()-1).containsChar('"'))
                throw String("Expected #include with a double-quoted relative filename");
            auto child=dir+relative(arg.unquoted());
            if(!juce::File::createFileWithoutCheckingPath(child).hasFileExtension("sfz;sfzh;inc;txt"))
                throw String("Unsupported SFZ include file: ")+child;
            append(child,source.read(child,remaining));
        }
        stack.remove(stack.size()-1);
    }
};

Block bank(const String& title, const Zones& zones, Source& source, const Block* raw,
           juce::FileOutputStream* disk=nullptr) {
    if(zones.empty() || zones.size()>4096) throw String("Expected 1 to 4096 sample regions");
    Stream memory,shdr,ibag,igen,phdr,pbag,pgen,inst,info,version;
    juce::OutputStream& out=disk ? static_cast<juce::OutputStream&>(*disk) : memory;
    version.writeShort(2); version.writeShort(1);
    info.write("INFO",4); chunk(info,"ifil",version);
    out.write("RIFF",4); out.writeInt(0); out.write("sfbk",4);
    chunk(out,"LIST",info);
    out.write("LIST",4); out.writeInt(0); out.write("sdtasmpl",8); out.writeInt(0);
    const auto origin=out.getPosition();
    // Optional Reidom region metadata, indexed by sample header. Included
    // in the content hash so different articulations never alias a bank.
    Stream articulations, layers;
    bool hasLayers=false;
    const bool extended=std::ranges::any_of(zones,[](const Zone& z){
        return z.trigger!=Trigger::attack || z.release>=0;
    });
    std::map<String,Sample> cache;
    auto gen=[&](int op,int v){ igen.writeShort(static_cast<short>(op)); igen.writeShort(static_cast<short>(v)); };
    auto bag=[&] {
        if(igen.getDataSize()/4>=65535) throw String("Too many sample parameters");
        ibag.writeShort(static_cast<short>(igen.getDataSize()/4)); ibag.writeShort(0);
    };
    int index=0,program=-1,programs=0;
    double headroom=0;
    for(const auto& zone:zones) headroom=std::max(headroom,zone.db);
    for(const auto& z:zones) {
        if(z.program!=program) {
            if(programs>=1024 || z.program<=program) throw String("Invalid program order");
            program=z.program;
            auto label=z.label.isEmpty()?title:z.label;
            name(phdr,label);
            phdr.writeShort(static_cast<short>(program%128)); phdr.writeShort(static_cast<short>(program/128));
            phdr.writeShort(static_cast<short>(programs)); pad(phdr,12);
            pbag.writeShort(static_cast<short>(programs)); pad(pbag,2);
            pgen.writeShort(41); pgen.writeShort(static_cast<short>(programs++));
            name(inst,label); inst.writeShort(static_cast<short>(index));
        }
        if(z.low<0 || z.high>127 || z.low>z.high || z.soft<0 || z.loud>127 || z.soft>z.loud || z.loud<1 ||
           z.root<0 || z.root>127 || z.tune < -12000 || z.tune>12000 || z.scale<0 || z.scale>1200 ||
           !(z.db>=-144 && z.db<= (disk?48:24)) || !(z.attack>=0 && z.attack<=17))
            throw String("Invalid sample key, velocity, tuning or level");
        auto [it,inserted]=cache.try_emplace(z.path);
        if(inserted) {
            if(!raw && !juce::File::createFileWithoutCheckingPath(z.path).hasFileExtension(audioExtensions))
                throw String("Expected WAV, FLAC or AIFF sample");
            Block b;
            if(!raw) {
                auto embedded=source.waves.extract(z.path);
                b=embedded.empty()?source.read(z.path,limit):std::move(embedded.mapped());
            }
            const auto& input=raw?*raw:b;
            it->second=decode(out,input.getData(),input.getSize(),false,origin,disk?mappedLimit:limit);
            if(disk && disk->getStatus().failed()) throw String("Cannot write sample cache: ")+disk->getStatus().getErrorMessage();
        }
        const auto& s=it->second;
        const int length=s.end-s.start;
        const int end=z.loopEnd<0?length:z.loopEnd;
        if(z.loopStart>=length || z.loopStart<0 || end>length || (end && z.loopStart>=end-1))
            throw String("Invalid sample loop");
        name(shdr,"Sample");
        for(int v:{s.start,s.end,s.start+z.loopStart,s.start+(end?end:length),s.rate}) shdr.writeInt(v);
        shdr.writeByte(static_cast<char>(z.root)); pad(shdr,3); shdr.writeShort(1);
        bag();
        gen(43,z.low+(z.high<<8)); gen(44,z.soft+(z.loud<<8));
        if(z.attack>0) gen(34,static_cast<int>(1200*std::log2(std::max(0.001,z.attack))));
        if(z.hold>0) gen(35,juce::roundToInt(1200*std::log2(std::max(.001,z.hold))));
        if(z.decay>0) gen(36,juce::roundToInt(1200*std::log2(std::max(.001,z.decay))));
        if(z.sustain<100) gen(37,juce::roundToInt(-200*std::log10(std::max(.00001,z.sustain/100))));
        hasLayers |= z.oneShot || s.right || z.sequence!=1 || z.keySwitch!=-1 || z.loopFade>0 ||
                     z.inHigh!=0 || z.outLow!=127;
        layers.writeInt(s.right);
        layers.writeInt(juce::roundToInt(z.loopFade*s.rate));
        // rSF2 byte 15: bit 7 plays through note-off; low seven bits select a choke group.
        for(int x:{z.sequence,z.position,z.keySwitch+1,z.inLow,z.inHigh,z.outLow,z.outHigh,z.oneShot?128+z.group:0})
            layers.writeByte(static_cast<char>(x));
        if(z.db<headroom) gen(48,juce::roundToInt(10*(headroom-z.db)));
        if(z.tune) {gen(51,z.tune/100);gen(52,z.tune%100);}
        if(end) gen(54,z.sustainLoop && z.release>=0 ? 3 : 1);
        if(extended) {
            articulations.writeInt(static_cast<int>(z.trigger));
            articulations.writeInt(z.release<0 ? -1 : juce::roundToInt(z.release*1000000));
        }
        if(z.scale!=100) gen(56,z.scale);
        gen(53,index++);
    }
    bag(); gen(0,0); name(shdr,"EOS"); pad(shdr,26);
    const auto pcmBytes=out.getPosition()-origin;
    Stream pdta,mod;
    name(phdr,"EOP"); pad(phdr,4); phdr.writeShort(static_cast<short>(programs)); pad(phdr,12);
    pbag.writeShort(static_cast<short>(programs)); pad(pbag,2);
    pad(pgen,4); pad(mod,10);
    name(inst,"EOI"); inst.writeShort(static_cast<short>(index));
    pdta.write("pdta",4);
    chunk(pdta,"phdr",phdr); chunk(pdta,"pbag",pbag); chunk(pdta,"pmod",mod); chunk(pdta,"pgen",pgen);
    chunk(pdta,"inst",inst); chunk(pdta,"ibag",ibag); chunk(pdta,"imod",mod); chunk(pdta,"igen",igen); chunk(pdta,"shdr",shdr);
    chunk(out,"LIST",pdta);
    if(extended) chunk(out,"rSF1",articulations);
    if(hasLayers) chunk(out,"rSF2",layers);
    const auto end=out.getPosition();
    if(!out.setPosition(origin-16) || !out.writeInt(static_cast<int>(pcmBytes+12)) ||
       !out.setPosition(origin-4) || !out.writeInt(static_cast<int>(pcmBytes)) ||
       !out.setPosition(4) || !out.writeInt(static_cast<int>(end-8)) || !out.setPosition(end))
        throw String("Cannot finalize sample bank");
    return memory.getMemoryBlock();
}
} // namespace

void writeSfzBank(const juce::File& file,const Block& doc,juce::FileOutputStream& disk) {
    Source source{file.getParentDirectory(),nullptr,{}};
    // 24/32-bit source samples can be larger than the normalized 16-bit bank.
    source.budget=mappedLimit*2;
    SfzIncludes includes{source};
    includes.append(file.getFileName(),doc);
    bank(file.getFileNameWithoutExtension(),readSfz(includes.expanded.toUTF8()),source,nullptr,&disk);
    disk.flush();
    if(disk.getStatus().failed()) throw String("Cannot flush sample bank: ")+disk.getStatus().getErrorMessage();
}

Block convert(const juce::File& file, const Block& bytes) {
    if(file.hasFileExtension("sf3")) return expandSf3(bytes);
    Source source{file.getParentDirectory(),nullptr,{}};
    auto title=file.getFileNameWithoutExtension();
    if(file.hasFileExtension(audioExtensions)) return bank(title,{Zone{}},source,&bytes);
    if(file.hasFileExtension("dls;gig")) return bank(title,readDls(bytes,source.waves),source,nullptr);
    if(file.hasFileExtension("exs")) return bank(title,readExs(bytes),source,nullptr);
    const bool bitwig=file.hasFileExtension("multisample");
    Block document;
    if(bitwig || file.hasFileExtension("dslibrary")) {
        source.zip=std::make_unique<juce::ZipFile>(std::make_unique<juce::MemoryInputStream>(bytes,false));
        if(source.zip->getNumEntries()>8192) throw String("Too many archive entries");
        String mapping;
        for(int i=0;i<source.zip->getNumEntries();++i) {
            const auto path=source.zip->getEntry(i)->filename;
            if(bitwig?path=="multisample.xml":path.endsWithIgnoreCase(".dspreset")) {
                if(mapping.isNotEmpty()) throw String("Multiple presets: extract and import one .dspreset");
                mapping=path;
            }
        }
        if(mapping.isEmpty()) throw String("No instrument mapping in archive");
        document=source.read(mapping,1024*1024);
        source.prefix=mapping.substring(0,mapping.lastIndexOfChar('/')+1);
    } else if(bytes.getSize()>1024*1024) throw String("Mapping exceeds 1 MiB");
    const auto& doc=source.zip?document:bytes;
    return bank(title,readMapping(mapText(doc),bitwig),source,nullptr);
}

Block expandSf3(const Block& input) {
    using namespace riff;
    const Bytes bytes(static_cast<const unsigned char*>(input.getData()),input.getSize());
    if(bytes.size()<12 || !is(bytes,"RIFF") || u32(bytes,4)!=bytes.size()-8 || !is(bytes.subspan(8),"sfbk"))
        throw String("Invalid SF3 header");
    const auto top=bytes.subspan(12);
    const auto version=riff::chunk(riff::chunk(top,"LIST","INFO"),"ifil");
    const auto smpl=riff::chunk(riff::chunk(top,"LIST","sdta"),"smpl");
    const auto pdta=riff::chunk(top,"LIST","pdta"), shdr=riff::chunk(pdta,"shdr");
    if(version.size()!=4 || u16(version,0)!=3 || smpl.empty() || shdr.size()<92 ||
       shdr.size()%46 || shdr.size()>8193*46) throw String("Invalid SF3 sample table");
    Stream pcm,sdta,info,v,tables,out,layers;
    bool stereo=false;
    tables.write("pdta",4); tables.write(pdta.data(),pdta.size());
    size_t consumed=0;
    for(size_t i=0;i+46<shdr.size();i+=46) {
        auto h=shdr.subspan(i,46);
        auto type=u16(h,44);
        const size_t first=u32(h,20),last=u32(h,24);
        if(!(type&16) || first>=last || last>smpl.size() || last-first>limit-consumed)
            throw String("Expected an all-Vorbis SF3 with valid byte ranges");
        const auto n=std::min(last+1,smpl.size())-first;
        if(n>limit-consumed) throw String("SF3 data exceeds import limit");
        consumed+=n;
        const auto sample=decode(pcm,smpl.data()+first,n,true);
        stereo |= sample.right!=0;
        layers.writeInt(sample.right);
        layers.writeInt(0);
        for(int x:{1,1,0,0,0,127,127,0}) layers.writeByte(static_cast<char>(x));
        const auto offset=4+(h.data()-pdta.data());
        tables.setPosition(offset+20);
        tables.writeInt(sample.start); tables.writeInt(sample.end);
        for(auto p:{28,32}) {
            auto point=u32(h,static_cast<size_t>(p));
            if(point>static_cast<unsigned>(sample.end-sample.start)) throw String("Invalid SF3 loop");
            tables.writeInt(sample.start+static_cast<int>(point));
        }
        tables.setPosition(offset+44); tables.writeShort(static_cast<short>(type&~16u));
    }
    v.writeShort(2); v.writeShort(1);
    info.write("INFO",4); chunk(info,"ifil",v);
    sdta.write("sdta",4); chunk(sdta,"smpl",pcm);
    out.write("RIFF",4); out.writeInt(0); out.write("sfbk",4);
    chunk(out,"LIST",info); chunk(out,"LIST",sdta); chunk(out,"LIST",tables);
    if(stereo) chunk(out,"rSF2",layers);
    out.setPosition(4); out.writeInt(static_cast<int>(out.getDataSize()-8));
    return out.getMemoryBlock();
}
} // namespace reidom::audio::samples
