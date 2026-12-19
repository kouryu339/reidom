#include "LocalSources.h"
#include "SampleImport.h"
#include "../protocol/JsonUtils.h"

namespace reidom::audio {
using namespace engine;
namespace {
juce::var metadata(const juce::File& file, int limit) {
    if (!file.existsAsFile() || file.isSymbolicLink() || file.getSize() > limit) return {};
    return juce::JSON::parse(file);
}
void publish(const juce::File& file, const void* data, size_t size) {
    juce::TemporaryFile temporary(file);
    if (!temporary.getFile().replaceWithData(data, size) || !temporary.overwriteTargetFileWithTemporary())
        throw juce::String("Cannot save the sound library. Check folder permissions and free space.");
}
}

bool isLocalSource(const juce::String& id) {
    return id.length() == 70 && id.startsWith("local.") &&
        id.substring(6).containsOnly("0123456789abcdef");
}
juce::File soundDirectory() {
    const auto location = juce::SystemStats::getEnvironmentVariable("REIDOM_SOUND_PACK_LOCATION", {});
    auto dir = juce::File::isAbsolutePath(location)
        ? stringProperty(metadata(juce::File(location), 32768), "directory") : juce::String{};
    if (!juce::File::isAbsolutePath(dir))
        dir = juce::SystemStats::getEnvironmentVariable("REIDOM_SOUND_PACK_DIR", {});
    return juce::File::isAbsolutePath(dir) ? juce::File(dir) : juce::File{};
}

juce::var importLocalSource(const juce::String& path) {
    const auto root = soundDirectory();
    if (root == juce::File{} || root.createDirectory().failed()) throw juce::String("Sound library folder is unavailable");
    if (!juce::File::isAbsolutePath(path)) throw juce::String("Choose a local instrument file");
    juce::File file(path);
    juce::String family = "custom";
    if (file.getFileName().endsWithIgnoreCase(".reidom-source.json")) {
        auto descriptor = metadata(file, 32768);
        const auto name = stringProperty(descriptor, "file");
        if (stringProperty(descriptor,"schema") != "reidom-source/v1" || name.isEmpty() ||
            !property(descriptor,"file").isString() || name.containsAnyOf("/\\:") || !file.getSiblingFile(name).hasFileExtension(samples::extensions))
            throw juce::String("Invalid source manifest: expected a sibling instrument filename");
        if (descriptor.getDynamicObject()->hasProperty("tag")) {
            const auto tag = property(descriptor,"tag");
            if (!tag.isString() || tag.toString().trim().isEmpty() || tag.toString().length() > 48)
                throw juce::String("Invalid source tag: expected 1 to 48 characters");
            family = tag.toString().trim();
        }
        file = file.getSiblingFile(name);
    }
    const auto size = file.getSize();
    const bool sf2=file.hasFileExtension("sf2"), sfz=file.hasFileExtension("sfz");
    const auto maxInput=sf2?samples::mappedLimit:sfz?1024u*1024:samples::limit;
    if (!file.hasFileExtension(samples::extensions) || file.isSymbolicLink() || size <= 0 || size > static_cast<juce::int64>(maxInput))
        throw juce::String("Unsupported instrument or oversized input: ")+file.getFileName();
    juce::TemporaryFile staged(root.getChildFile("import.sf2"));
    const auto temp=staged.getFile();
    if (sf2) {
        juce::FileInputStream input(file);
        juce::FileOutputStream out(temp);
        if(!input.openedOk() || !out.openedOk() || out.writeFromInputStream(input,size)!=size)
            throw juce::String("Cannot stage SoundFont");
        out.flush();
        if(out.getStatus().failed()) throw out.getStatus().getErrorMessage();
    } else {
        juce::MemoryBlock bytes;
        juce::FileInputStream stream(file);
        if (!stream.openedOk() || stream.readIntoMemoryBlock(bytes, static_cast<size_t>(size)) != static_cast<size_t>(size))
            throw juce::String("Cannot read the selected file");
        if(sfz) {
            juce::FileOutputStream out(temp,262144);
            if(!out.openedOk()) throw out.getStatus().getErrorMessage();
            samples::writeSfzBank(file,bytes,out);
        } else {
            bytes=samples::convert(file,bytes);
            if(bytes.getSize()>samples::limit || !temp.replaceWithData(bytes.getData(),bytes.getSize()))
                throw juce::String("Cannot stage decoded instrument (128 MiB limit)");
        }
    }
    const auto length=temp.getSize();
    if(length<=0 || length>samples::mappedLimit) throw juce::String("Invalid or oversized decoded bank");
    juce::var presets;
    juce::String id;
    {
        const auto view=openBank(temp,static_cast<size_t>(length));
        if(!view.mapping) throw juce::String("Cannot verify staged bank");
        presets=inspectSoundBank(view.bytes);
        id=view.id;
    }
    if (!presets.isArray()) throw juce::String("Unsupported sound bank: no playable PCM SF2 presets");
    const auto bank = root.getChildFile(id + ".sf2");
    const bool intact=!bank.isSymbolicLink() && bank.getSize()==length &&
        openBank(bank,static_cast<size_t>(length)).id==id;
    if (!intact && !temp.replaceFileIn(bank)) throw juce::String("Cannot publish bank; check disk space and open files");
    const auto entry = object({{"schema","reidom-library-entry/v1"},{"label",file.getFileNameWithoutExtension().substring(0,80)},
        {"family",family},{"file_bytes",length},{"presets",presets}});
    const auto json = juce::JSON::toString(entry, true);
    publish(root.getChildFile(id + ".json"), json.toRawUTF8(), json.getNumBytesAsUTF8());
    return object({{"id",id},{"label",property(entry,"label")},{"count",presets.size()},{"presets",presets},{"family",family}});
}

juce::var listLocalSounds() {
    juce::Array<juce::var> rows;
    const auto root = soundDirectory();
    if (!root.isDirectory()) return rows;
    for (const auto& file : root.findChildFiles(juce::File::findFiles, false, "local.*.json")) {
        const auto id = file.getFileNameWithoutExtension();
        if (!isLocalSource(id)) continue;
        const auto entry = metadata(file, 256*1024);
        const auto bank = root.getChildFile(id+".sf2");
        if (stringProperty(entry,"schema") != "reidom-library-entry/v1" || bank.isSymbolicLink() ||
            bank.getSize() <= 0 || bank.getSize() != static_cast<juce::int64>(property(entry,"file_bytes"))) continue;
        const auto presets = property(entry,"presets");
        if (const auto* list = presets.getArray()) for (const auto& preset : *list)
            rows.add(object({{"id",id},{"preset",property(preset,"id")},{"label",property(preset,"name")},
                {"library",property(entry,"label")},{"family",property(entry,"family")},{"installed",true}}));
    }
    return rows;
}
}
