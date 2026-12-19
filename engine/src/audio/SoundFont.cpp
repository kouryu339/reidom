#include "SoundFont.h"
#include "BankReadAhead.h"
#include "BankChunks.h"
#include "SampleImport.h"
#include "LocalSources.h"
#include "ReidomStarter.h"
#include "../protocol/JsonUtils.h"
#include <algorithm>
#include <array>
#include <bit>
#include <bitset>
#include <cmath>
#include <cstring>
#include <span>
#include <map>

namespace reidom::audio {
namespace {
using namespace riff;
struct Table {
    Bytes bytes;
    Size stride;
    Size count() const { return bytes.size()/stride; }
    bool valid(Size minimum, Size maximum) const {
        return bytes.size()%stride==0 && count()>=minimum && count()<=maximum;
    }
    Bytes operator[](Size i) const { return bytes.subspan(i*stride,stride); }
};

struct Region {
    Size start, end, loopStart, loopEnd;
    int keyFirst, keyLast, velFirst, velLast;
    int root, loopMode;
    double rate, tune, scale, gain, attack, hold, decay, sustain;
    samples::Trigger trigger=samples::Trigger::attack;
    double release=-1;
    Size rightOffset=0, crossfade=0;
    double leftGain=1,rightGain=1;
    int sequence=1,position=1,keySwitch=-1;
    int inLow=0,inHigh=0,outLow=127,outHigh=127;
    bool oneShot=false;
    int group=0;
    bool onRelease() const noexcept {return trigger==samples::Trigger::release;}
    bool matches(int velocity,bool legato,LayerState state) const noexcept {
        return velocity>=velFirst && velocity<=velLast &&
            (keySwitch<0 || keySwitch==state.articulation) &&
            int(state.sequence%sequence)+1==position &&
            (onRelease() || trigger==samples::Trigger::attack || (trigger==samples::Trigger::legato)==legato);
    }
    double blend(double cc) const noexcept {
        if(cc<inLow || cc>outHigh) return 0;
        double weight=1;
        if(cc<inHigh) weight*=(cc-inLow)/(inHigh-inLow);
        if(cc>outLow) weight*=(outHigh-cc)/(outHigh-outLow);
        return std::sqrt(weight);
    }
};
struct Preset {
    juce::String name;
    int code;
    std::vector<Region> regions;
    struct KeyLayer { uint16_t region; double rate; };
    std::array<std::vector<KeyLayer>,128> keys;
    bool dynamics=false;
    std::array<int,128> defaultSwitch{}; // zero means no switch; otherwise MIDI key + 1
    // Only dense keys need a velocity index. The audio thread never scans all drum layers.
    using ByVelocity=std::array<std::vector<KeyLayer>,128>;
    std::map<int,ByVelocity> dense;
    const std::vector<KeyLayer>& candidates(int pitch,int velocity) const noexcept {
        const auto& all=keys[pitch];
        if(all.size()<=24) return all;
        return dense.find(pitch)->second[std::clamp(velocity,0,127)];
    }
};

// Values inherit within a level and add across instrument/preset levels.
struct Zone {
    std::array<int,61> value{};
    std::bitset<61> set;
    int get(Size gen, int fallback=0) const { return set.test(gen) ? value[gen] : fallback; }
};

struct Zones {
    Table headers, bags, generators;
    Size headerOffset;
    bool valid() const {
        if (!headers.valid(2,1025) || !bags.valid(2,8193) || !generators.valid(1,65536)) return false;
        for (Size i=0;i<headers.count();++i) {
            const auto v=u16(headers[i],headerOffset);
            if (v>=bags.count() || (i && v<u16(headers[i-1],headerOffset))) return false;
        }
        for (Size i=0;i<bags.count();++i) {
            const auto v=u16(bags[i],0);
            if (v>=generators.count() || (i && (v<u16(bags[i-1],0) || v-u16(bags[i-1],0)>64))) return false;
        }
        return u16(headers[headers.count()-1],headerOffset)==bags.count()-1;
    }
    template<class Visit>
    bool visit(Size i, Size required, Visit callback) const {
        const Size first=u16(headers[i],headerOffset), last=u16(headers[i+1],headerOffset);
        Zone global;
        for (Size b=first;b<last;++b) {
            auto zone=global;
            bool local=false;
            for (Size g=u16(bags[b],0);g<u16(bags[b+1],0);++g) {
                const auto gen=u16(generators[g],0);
                if (gen>=zone.value.size()) continue;
                zone.set.set(gen);
                zone.value[gen]=(gen==41 || gen==53 || gen==43 || gen==44) ?
                    static_cast<int>(u16(generators[g],2)) : s16(generators[g],2);
                local |= gen==required;
            }
            if (!local) { if (b!=first) return false; global=zone; }
            else if (!callback(zone)) return false;
        }
        return true;
    }
};

int integer(const juce::var& x, int minimum, int maximum) {
    if (!x.isInt() && !x.isInt64() && !x.isDouble()) return -1;
    const double v=static_cast<double>(x);
    return std::isfinite(v) && v>=minimum && v<=maximum && v==std::floor(v) ? static_cast<int>(v) : -1;
}
}

struct SoundFontBank {
    juce::String name, encoded;
    Size fileBytes=0, memoryBytes=0;
    std::vector<int16_t> frames;
    std::unique_ptr<juce::MemoryMappedFile> mapping;
    riff::Bytes mappedFrames;
    int16_t operator[](Size index) const noexcept {
        return mapping ? static_cast<int16_t>(riff::s16(mappedFrames,index*2)) : frames[index];
    }
    std::vector<Preset> presets;
};

namespace {
bool parse(Bytes bytes, SoundFontBank& bank, bool inspectOnly=false) {
    if (bytes.size()<12 || !is(bytes,"RIFF") || u32(bytes,4)!=bytes.size()-8 || !is(bytes.subspan(8),"sfbk")) return false;
    const auto data=bytes.subspan(12), info=chunk(data,"LIST","INFO"),
        version=chunk(info,"ifil"), sample=chunk(chunk(data,"LIST","sdta"),"smpl"),
        hydra=chunk(data,"LIST","pdta");
    if (version.size()!=4 || u16(version,0)!=2 || sample.size()%2 || sample.size()<4) return false;
    const Zones presets{{chunk(hydra,"phdr"),38},{chunk(hydra,"pbag"),4},{chunk(hydra,"pgen"),4},24};
    const Zones instruments{{chunk(hydra,"inst"),22},{chunk(hydra,"ibag"),4},{chunk(hydra,"igen"),4},20};
    const Table samples{chunk(hydra,"shdr"),46};
    if (!presets.valid() || !instruments.valid() || !samples.valid(2,8193)) return false;
    const auto layers=chunk(data,"rSF2");
    if(!layers.empty() && layers.size()!=16*(samples.count()-1)) return false;
    const auto articulations=chunk(data,"rSF1");
    if(!articulations.empty() && articulations.size()!=8*(samples.count()-1)) return false;
    const auto frameCount=static_cast<int64_t>(sample.size()/2);
    Size regions=0, keyEntries=0, visited=0;
    for (Size p=0;p+1<presets.headers.count();++p) {
        const auto h=presets.headers[p];
        const auto program=u16(h,20), bankNumber=u16(h,22);
        if (program>127 || bankNumber>128) return false;
        const auto name=juce::String::fromUTF8(reinterpret_cast<const char*>(h.data()),20).trim();
        Preset preset{name.isEmpty()? "Preset" : name,static_cast<int>(bankNumber*128+program),{},{}};
        const auto ok=presets.visit(p,41,[&](const Zone& pg) {
            const auto inst=static_cast<Size>(pg.get(41));
            if (inst+1>=instruments.headers.count()) return false;
            return instruments.visit(inst,53,[&](const Zone& ig) {
                if (++visited>16384) return false;
                const auto s=static_cast<Size>(ig.get(53));
                if (s+1>=samples.count()) return false;
                const auto sh=samples[s];
                const auto rate=u32(sh,36), type=u16(sh,44);
                if (rate<400 || rate>192000 || (type!=1 && type!=2 && type!=4 && type!=8)) return false;
                const auto offset=[&](Size position, Size fine, Size coarse) {
                    return int64_t(u32(sh,position)) + ig.get(fine) + int64_t(ig.get(coarse))*32768;
                };
                const auto start=offset(20,0,4), end=offset(24,1,12);
                const auto ls=offset(28,2,45), le=offset(32,3,50);
                const auto mode=ig.get(54)&3;
                if (start<0 || end<=start+1 || end>frameCount ||
                    ((mode==1 || mode==3) && (ls<start || le> end || le<=ls+1))) return false;
                const int kr=ig.get(43,0x7f00), pr=pg.get(43,0x7f00),
                    vr=ig.get(44,0x7f00), pv=pg.get(44,0x7f00);
                const auto k0=std::max(kr&255,pr&255), k1=std::min({kr>>8,pr>>8,127}),
                    v0=std::max({vr&255,pv&255,1}), v1=std::min({vr>>8,pv>>8,127});
                if (k0>k1 || v0>v1) return true;
                const auto root=ig.get(58,sh[40]<=127 ? sh[40] : 60);
                if (root<0 || root>127 || ++regions>4096) return false;
                const auto sum=[&](Size op,int base) { return ig.get(op,base)+pg.get(op); };
                const auto secs=[&](Size op) { return std::exp2(std::clamp(sum(op,-12000),-12000,5000)/1200.0); };
                const auto gain=std::pow(10.0,-std::clamp(sum(48,0),0,1440)/200.0);
                const auto sustain=std::pow(10.0,-std::clamp(sum(37,0),0,1440)/200.0);
                const auto tune=std::clamp(sum(51,0),-120,120)*100+std::clamp(sum(52,0),-1200,1200)
                    +std::bit_cast<int8_t>(sh[41]);
                const auto scale=std::clamp(ig.get(56,100),0,1200);
                const auto index=static_cast<uint16_t>(preset.regions.size());
                preset.regions.push_back({static_cast<Size>(start),static_cast<Size>(end),
                    static_cast<Size>(std::max(int64_t{0},ls)),static_cast<Size>(std::max(int64_t{0},le)),
                    k0,k1,v0,v1,root,mode,double(rate),double(tune),double(scale),gain,secs(34),secs(35),secs(36),sustain});
                auto& region=preset.regions.back();
                if(ig.get(38,-32768)!=-32768) region.release=secs(38);
                const auto pan=std::clamp(sum(17,0)/500.,-1.,1.);
                region.leftGain=type==2 ? 0 : std::sqrt(std::min(1.,1-pan));
                region.rightGain=type==4 ? 0 : std::sqrt(std::min(1.,1+pan));
                if(!layers.empty()) {
                    const auto row=layers.subspan(s*16,16);
                    region.rightOffset=u32(row,0);
                    if(region.rightOffset>static_cast<Size>(frameCount-end)) return false;
                    if(mode==1 || mode==3)
                        region.crossfade=std::min<Size>(u32(row,4),static_cast<Size>(le-ls)/2);
                    region.sequence=row[8]; region.position=row[9]; region.keySwitch=int(row[10])-1;
                    region.inLow=row[11]; region.inHigh=row[12]; region.outLow=row[13]; region.outHigh=row[14];
                    region.oneShot=(row[15]&128)!=0;
                    region.group=row[15]&127;
                    if(region.group && !region.oneShot) return false;
                    preset.dynamics |= region.inHigh!=0 || region.outLow!=127;
                    if(!region.sequence || !region.position || region.position>region.sequence ||
                       region.keySwitch>127 || region.inHigh>127 || region.outHigh>127 ||
                       region.inLow>region.inHigh || region.outLow>region.outHigh) return false;
                }
                if(!articulations.empty()) {
                    auto& r=preset.regions.back();
                    auto trigger=u32(articulations,s*8);
                    auto micros=u32(articulations,s*8+4);
                    if(trigger>3 || (micros!=0xffffffffu && micros>100000000u)) return false;
                    r.trigger=static_cast<reidom::audio::samples::Trigger>(trigger);
                    if(micros!=0xffffffffu) r.release=micros/1000000.;
                }
                if(region.oneShot && (region.trigger!=samples::Trigger::attack || mode==1 || mode==3)) return false;
                for (int key=k0;key<=k1;++key) {
                    auto& list=preset.keys[static_cast<Size>(key)];
                    if (++keyEntries>131072) return false;
                    if(!region.onRelease() && region.keySwitch>=0 && !preset.defaultSwitch[key])
                        preset.defaultSwitch[key]=region.keySwitch+1;
                    const auto ratio=std::exp2(((key-region.root)*region.scale+region.tune)/1200.);
                    list.push_back({index,region.rate*ratio});
                }
                return true;
            });
        });
        if (!ok) return false;
        for(int key=0;key<128;++key) {
            // Choke scheduling is per MIDI note. Never mute unrelated layers of the same key.
            const auto& entries=preset.keys[key];
            if(!entries.empty()) {
                const auto group=preset.regions[entries.front().region].group;
                for(const auto& layer:entries)
                    if(preset.regions[layer.region].group!=group) return false;
            }
            if(preset.keys[key].size()<=24) continue;
            auto& table=preset.dense[key];
            bank.memoryBytes+=sizeof(table);
            for(const auto& layer:preset.keys[key]) {
                const auto& zone=preset.regions[layer.region];
                for(int v=zone.velFirst;v<=zone.velLast;++v) {
                    if(table[v].size()>=24 || ++keyEntries>131072) return false;
                    table[v].push_back(layer);
                }
            }
        }
        if (!preset.regions.empty()) bank.presets.push_back(std::move(preset));
    }
    if (bank.presets.empty()) return false;
    std::ranges::sort(bank.presets,{},&Preset::code);
    if (std::ranges::adjacent_find(bank.presets,{},&Preset::code)!=bank.presets.end()) return false;
    if(inspectOnly) return true;
    if(bank.mapping) bank.mappedFrames=sample;
    else {
        bank.frames.resize(static_cast<Size>(frameCount));
        for (Size i=0;i<bank.frames.size();++i) bank.frames[i]=static_cast<int16_t>(s16(sample,i*2));
    }
    bank.memoryBytes+=bank.frames.capacity()*sizeof(int16_t)+bank.encoded.length()+
        bank.presets.capacity()*sizeof(Preset)+regions*sizeof(Region)*2+keyEntries*sizeof(Preset::KeyLayer)*2;
    return true;
}

const juce::var& packCatalog() {
    static const auto catalog = juce::JSON::parse(juce::String::fromUTF8(
        ReidomStarter::soundpacks_json, ReidomStarter::soundpacks_jsonSize));
    return catalog;
}

juce::var packInfo(const juce::String& id) {
    if (const auto* entries = packCatalog().getArray())
        for (const auto& pack : *entries)
            if (engine::stringProperty(pack, "id") == id) return pack;
    return {};
}

juce::File packFile(const juce::String& id) {
    auto root = soundDirectory();
    return root == juce::File{} ? juce::File{} : root.getChildFile(id + ".sf2");
}

bool packInstalled(const juce::File& file, const juce::var& pack) {
    const auto expected = static_cast<juce::int64>(engine::property(pack, "file_bytes"));
    return expected > 0 && expected <= 128 * 1024 * 1024 && file.getSize() == expected && !file.isSymbolicLink();
}

std::shared_ptr<const SoundFontBank> installedPack(const juce::String& id, const juce::var& pack) {
    const bool local = isLocalSource(id);
    auto file = packFile(id);
    if (!local && !packInstalled(file, pack)) file = packFile("local." + engine::stringProperty(pack,"file_sha256"));
    if (file.isSymbolicLink() || (local ? file.getSize() <= 0 || file.getSize() > samples::mappedLimit : !packInstalled(file, pack))) return {};
    // The ID identifies fixed content. Check the current folder before using the shared bank.
    static std::map<juce::String, std::weak_ptr<const SoundFontBank>> cache;
    if (auto it = cache.find(id); it != cache.end()) if (auto bank = it->second.lock()) return bank;
    const auto expected = static_cast<Size>(file.getSize());
    auto view=openBank(file,expected);
    if (!view.mapping || view.id != (local ? id : "local." + engine::stringProperty(pack,"file_sha256"))) return {};
    size_t liveBytes = 0;
    for (auto it = cache.begin(); it != cache.end();) {
        if (auto live = it->second.lock()) { liveBytes += live->memoryBytes; ++it; }
        else it = cache.erase(it);
    }
    auto bank = std::make_shared<SoundFontBank>();
    bank->name = engine::stringProperty(pack, "label");
    bank->fileBytes = expected;
    if(local && expected>32u*1024*1024) bank->mapping=std::move(view.mapping);
    if (!parse(view.bytes, *bank)) return {};
    if (liveBytes + bank->memoryBytes > 384u*1024*1024) return {};
    cache[id] = bank;
    return bank;
}
}

juce::var inspectSoundBank(riff::Bytes bytes) {
    SoundFontBank bank;
    if (!parse(bytes, bank, true)) return {};
    juce::Array<juce::var> presets;
    for (const auto& p : bank.presets) presets.add(engine::object({{"id",p.code},{"name",p.name}}));
    return presets;
}

juce::var installedSounds() {
    auto rows = listLocalSounds();
    if (const auto* catalog = packCatalog().getArray())
        for (const auto& pack : *catalog)
            if (packInstalled(packFile(engine::stringProperty(pack,"id")), pack)) {
                auto row = pack.clone();
                row.getDynamicObject()->setProperty("installed", true);
                rows.append(row);
            }
    return rows;
}

namespace {
constexpr std::pair<const char*, int> starterPrograms[]{
    {"starter.piano", 0}, {"starter.guitar", 24}, {"starter.bass", 33}, {"starter.drums", 16384},
};

std::shared_ptr<const SoundFontBank> embeddedBank(const char* data, Size size) {
    auto result = std::make_shared<SoundFontBank>();
    if (!parse({reinterpret_cast<const unsigned char*>(data), size}, *result))
        throw std::runtime_error("Invalid embedded Reidom SoundFont");
    return result;
}

struct EmbeddedLibrary {
    juce::var catalog;
    std::shared_ptr<const SoundFontBank> (*load)();
};

const auto& extensionBanks() {
    using namespace ReidomStarter;
    static const std::array banks{
        EmbeddedLibrary{juce::JSON::parse(juce::String::fromUTF8(orchestrainstruments_json, orchestrainstruments_jsonSize)), [] {
            static const auto bank = embeddedBank(orchestra_sf2, orchestra_sf2Size);
            return bank;
        }},
        EmbeddedLibrary{juce::JSON::parse(juce::String::fromUTF8(bandinstruments_json, bandinstruments_jsonSize)), [] {
            static const auto bank = embeddedBank(band_sf2, band_sf2Size);
            return bank;
        }},
    };
    return banks;
}

const juce::Array<juce::var>& presetsIn(const EmbeddedLibrary& library) {
    if (const auto* presets = library.catalog.getArray()) return *presets;
    throw std::runtime_error("Invalid embedded instrument catalog");
}
}

juce::Array<juce::var> starterInstrumentIds() {
    juce::Array<juce::var> ids;
    for (const auto& item : starterPrograms) ids.add(juce::var(item.first));
    for (const auto& library : extensionBanks())
        for (const auto& patch : presetsIn(library)) ids.add(engine::property(patch, "id"));
    return ids;
}

SoundFont starterInstrument(const juce::String& id) {
    if (!id.startsWith("starter.")) return {};
    auto code = -1;
    std::shared_ptr<const SoundFontBank> bank;
    for (const auto& [name, program] : starterPrograms)
        if (id == name) {
            static const auto starter = embeddedBank(ReidomStarter::starter_sf2, ReidomStarter::starter_sf2Size);
            bank = starter;
            code = program;
            break;
        }
    for (const auto& library : extensionBanks()) {
        if (bank) break;
        for (const auto& patch : presetsIn(library))
            if (engine::stringProperty(patch, "id") == id) {
                bank = library.load();
                code = engine::intProperty(patch, "program", -1);
                break;
            }
    }
    if (!bank) return {};
    auto preset = std::ranges::lower_bound(bank->presets,code,{},&Preset::code);
    if (preset == bank->presets.end() || preset->code != code)
        throw std::runtime_error("Missing embedded Reidom Starter preset");
    return {bank, static_cast<int>(preset-bank->presets.begin())};
}

std::optional<juce::String> readSoundFont(const juce::var& value, SoundFont& destination, bool allowMissingPack) {
    const auto code=integer(engine::property(value,"preset"),0,16511);
    if (code<0) return "Choose a SoundFont preset";
    const auto packId = engine::stringProperty(value, "pack_id");
    const auto data = engine::property(value, "sf2_base64");
    if (packId.isNotEmpty()) {
        const auto pack = packInfo(packId);
        if (!data.isVoid() || (!isLocalSource(packId) && (!pack.isObject() || engine::intProperty(pack, "preset", -1) != code)))
            return "Unknown sound pack or preset";
        auto bank = installedPack(packId, pack);
        if (bank) {
            const auto found = std::ranges::lower_bound(bank->presets, code, {}, &Preset::code);
            if (found != bank->presets.end() && found->code == code) {
                const auto index = static_cast<int>(found - bank->presets.begin());
                destination = {std::move(bank), index, packId, code, false};
                return std::nullopt;
            }
        }
        if (!allowMissingPack || bank) return "Sound source or preset unavailable, invalid, or exceeds the library memory limit";
        destination = starterInstrument("starter.piano");
        destination.packId = packId;
        destination.packPreset = code;
        destination.packMissing = true;
        return std::nullopt;
    }
    auto bank=destination.bank;
    if (!data.isVoid()) {
        if (!data.isString() || data.toString().length()>static_cast<int>((kSoundFontBytes+2)/3*4))
            return "SoundFont must be a PCM SF2 bank no larger than 6 MiB";
        auto next=std::make_shared<SoundFontBank>();
        next->name=juce::File::createLegalFileName(engine::stringProperty(value,"name","SoundFont")).trim().substring(0,80);
        next->encoded=data.toString();
        juce::MemoryBlock bytes;
        juce::MemoryOutputStream output(bytes,false);
        if (!juce::Base64::convertFromBase64(output,next->encoded)) return "Invalid SoundFont file data";
        output.flush();
        next->fileBytes=bytes.getSize();
        if (next->fileBytes>kSoundFontBytes || !parse({static_cast<const unsigned char*>(bytes.getData()),bytes.getSize()},*next))
            return "Unsupported or malformed SF2 bank, or bank exceeds voice limits";
        bank=std::move(next);
    }
    if (!bank || (data.isVoid() && destination.packId.isNotEmpty())) return "Choose a SoundFont file first";
    const auto found=std::ranges::lower_bound(bank->presets,code,{},&Preset::code);
    if (found==bank->presets.end() || found->code!=code) return "SoundFont preset has no playable PCM regions";
    const auto index=static_cast<int>(found-bank->presets.begin());
    destination={std::move(bank),index};
    return std::nullopt;
}

juce::var soundFontVar(const SoundFont& sound, bool includeData) {
    if (!sound.bank) return {};
    const auto& bank=*sound.bank;
    const auto& preset=bank.presets[static_cast<Size>(sound.preset)];
    if (sound.packId.isNotEmpty()) {
        const auto name = isLocalSource(sound.packId) ? (sound.packMissing ? juce::String("SF2 #") + juce::String(sound.packPreset) : preset.name) : engine::stringProperty(packInfo(sound.packId), "label", bank.name);
        return engine::object({{"name", name}, {"preset", sound.packPreset}, {"preset_name", name},
                               {"pack_id", sound.packId}, {"pack_missing", sound.packMissing}});
    }
    auto value=engine::object({{"name",bank.name},{"preset",preset.code},{"preset_name",preset.name}});
    juce::Array<juce::var> presets;
    for (const auto& entry : bank.presets)
        presets.add(engine::object({{"id",entry.code},{"name",entry.name}}));
    value.getDynamicObject()->setProperty("presets",juce::var(presets));
    if (includeData) value.getDynamicObject()->setProperty("sf2_base64",bank.encoded);
    return value;
}

// Downloaded banks have their own fixed-catalog size bound and share one bank instance.
std::size_t soundFontBytes(const SoundFont& sound) noexcept { return sound.bank && sound.packId.isEmpty() ? sound.bank->fileBytes : 0; }
std::size_t mappedBankBytes(const SoundFont& sound) noexcept {return sound.bank && sound.bank->mapping?sound.bank->fileBytes:0;}
std::size_t residentBankBytes(const SoundFont& sound) noexcept {return sound.bank?sound.bank->memoryBytes:0;}
std::size_t soundFontMemory(const SoundFont& sound) noexcept { return sound.bank && sound.packId.isEmpty() ? sound.bank->memoryBytes : 0; }

juce::String soundFontKeyMap(const SoundFont& sound) {
    if (!sound.bank) return {};
    char mask[129]{};
    const auto& keys = sound.bank->presets[static_cast<Size>(sound.preset)].keys;
    for (Size i = 0; i < keys.size(); ++i) mask[i] = keys[i].empty() ? '0' : '1';
    return juce::String(mask);
}

std::pair<int,int> soundFontPreviewNote(const SoundFont& sound) noexcept {
    if (!sound.bank) return {60,90};
    const auto& preset=sound.bank->presets[static_cast<Size>(sound.preset)];
    const auto preferred=preset.code>=16384 ? 36 : 60;
    int score=std::numeric_limits<int>::max(), key=preferred, velocity=90;
    for (const auto& region : preset.regions) {
        if(region.onRelease() || region.trigger==samples::Trigger::legato) continue;
        const auto p=std::clamp(preferred,region.keyFirst,region.keyLast);
        const auto v=std::clamp(90,region.velFirst,region.velLast);
        const auto distance=std::abs(p-preferred)*128+std::abs(v-90);
        if (distance<score) { score=distance; key=p; velocity=v; }
    }
    return {key,velocity};
}

void warmLayers(PageBudget& budget,const SoundFont& sound,int pitch,int velocity,uint32_t mask,
                double age,double until,double duration) noexcept {
    if(!mappedBankBytes(sound) || pitch<0 || pitch>127) return;
    const auto& layers=sound.bank->presets[sound.preset].candidates(pitch,velocity);
    const auto pcm=sound.bank->mappedFrames;
    mask&=(1u<<layers.size())-1;
    while(mask && !budget.full()) {
        const auto [index,rate]=layers[std::countr_zero(mask)];
        mask&=mask-1;
        const auto& r=sound.bank->presets[sound.preset].regions[index];
        const double offset=r.onRelease()?duration:0.;
        if(until<=offset) continue;
        const auto span=std::max(0.,until-std::max(age,offset))*rate;
        auto pos=r.start+std::max(0.,age-offset)*rate;
        const bool looping=r.loopMode==1 || (r.loopMode==3 && age<duration);
        const auto end=looping?r.loopEnd:r.end;
        if(looping && pos>=end) {
            const auto begin=r.loopStart+r.crossfade;
            pos=begin+std::fmod(pos-end,double(end-begin));
        }
        if(!(pos>=r.start && pos<end)) continue;
        auto warm=[&](size_t start,size_t limit) {
            const auto frames=std::min(limit-start,static_cast<size_t>(std::min(span,65536.))+4);
            budget.warm(pcm.subspan(2*start,2*frames));
            if(r.rightOffset) budget.warm(pcm.subspan(2*(start+r.rightOffset),2*frames));
        };
        warm(static_cast<size_t>(pos),end);
        if(looping && pos+span+r.crossfade>=end) warm(r.loopStart,end);
    }
}

bool dynamicLayers(const SoundFont& sound) noexcept {
    return sound.bank && sound.bank->presets[static_cast<Size>(sound.preset)].dynamics;
}

double soundFontRelease(const SoundFont& sound,int pitch,int velocity,bool legato,LayerState& state,
                        double duration,uint32_t* mask) noexcept {
    if(mask) *mask=0;
    state.chokeGroup=0;
    if(!sound.bank || pitch<0 || pitch>127) return 0;
    const auto& preset=sound.bank->presets[static_cast<Size>(sound.preset)];
    if(state.articulation<0) state.articulation=preset.defaultSwitch[pitch]-1;
    double tail=0;
    unsigned slot=0;
    for(auto [index,rate]:preset.candidates(pitch,velocity)) {
        const auto bit=1u<<slot++;
        const auto& r=preset.regions[index];
        if(!r.matches(velocity,legato,state)) continue;
        if(mask) *mask|=bit;
        const auto length=std::min(100.,(r.end-r.start)/rate);
        if(r.group) state.chokeGroup=r.group;
        tail=std::max(tail,r.oneShot?length-duration:r.onRelease()?length:r.release);
    }
    return tail;
}

Frame soundFontVoice(const SoundFont& sound, int pitch, int velocity, double elapsed,
                      double duration, double phaseTime, bool legato, LayerState state,uint32_t mask) noexcept {
    if (!sound.bank || pitch<0 || pitch>127 || elapsed<0 || phaseTime<0) return 0;
    if(state.chokeAt>=0 && elapsed>=state.chokeAt) return 0;
    const auto& preset=sound.bank->presets[static_cast<Size>(sound.preset)];
    if(state.articulation<0) state.articulation=preset.defaultSwitch[pitch]-1;
    const auto& frames=*sound.bank;
    Frame mixed;
    const auto& layers=preset.candidates(pitch,velocity);
    // Only immutable arrangement snapshots have a preselected layer mask.
    // Preview/live events use the sentinel and match on demand. Max 24 layers.
    const bool live=mask==UINT32_MAX;
    mask&=(1u<<layers.size())-1;
    while(mask) {
        const auto [index,rate]=layers[std::countr_zero(mask)];
        mask&=mask-1;
        const auto& r=preset.regions[index];
        if (live && !r.matches(velocity,legato,state)) continue;
        const auto blend=r.blend(state.dynamics*127.);
        if(blend<=0) continue;
        const auto age=r.onRelease()?elapsed-duration:elapsed;
        if(age<0 || (!r.oneShot && !r.onRelease() && elapsed>=duration+std::max(0.,r.release))) continue;
        auto position=double(r.start)+(r.onRelease()?age:phaseTime)*rate;
        const bool looping=!r.onRelease() && (r.loopMode==1 || (r.loopMode==3 && elapsed<duration));
        const auto wrap=[&](double pos) {
            if(pos<r.loopEnd) return pos;
            const auto begin=r.loopStart+r.crossfade;
            return begin+std::fmod(pos-r.loopEnd,double(r.loopEnd-begin));
        };
        if(looping) position=wrap(position);
        else if(!r.onRelease() && r.loopMode==3) {
            const auto after=(elapsed-duration)*rate;
            position=wrap(position-after)+after;
        }
        if(!std::isfinite(position) || position<r.start || position>=r.end-1) continue;
        const auto read=[&](Size offset) {
            const auto end=looping?r.loopEnd:r.end;
            auto v=interpolate(frames,position+offset,r.start+offset,end+offset,r.loopStart+offset,looping);
            if(looping && r.crossfade && position>=end-r.crossfade) {
                const auto delta=position-(end-r.crossfade);
                const auto other=interpolate(frames,r.loopStart+delta+offset,r.start+offset,end+offset);
                v+=(other-v)*(delta/r.crossfade);
            }
            return v;
        };
        const auto held=(r.oneShot || r.onRelease())?age:std::min(elapsed,duration);
        const auto decay=1.0-(1-r.sustain)*std::clamp((held-r.attack-r.hold)/r.decay,0.0,1.0);
        const auto fade=r.oneShot ? std::min(1.,(r.end-position)/(rate*.003))
            : r.onRelease()?1.:r.release<0 ? std::min(1.,(duration-elapsed)/.012)
            : elapsed<=duration ? 1. : 1.-(elapsed-duration)/r.release;
        const auto gain=std::min(1.,held/r.attack)*fade*decay*blend*r.gain/32768.;
        const auto l=read(0);
        mixed.left+=l*gain*r.leftGain;
        mixed.right+=(r.rightOffset?read(r.rightOffset):l)*gain*r.rightGain;
    }
    if(state.chokeAt>=0) mixed=mixed*std::min(1.,(state.chokeAt-elapsed)/LayerState::chokeFade);
    return {std::clamp(mixed.left,-1.,1.),std::clamp(mixed.right,-1.,1.)};
}
} // namespace reidom::audio
