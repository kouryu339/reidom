#include "ReidomEngine.h"
#include "ProjectTiming.h"
#include "SplitNotes.h"
#include "MixSettings.h"
#include "NoteTransform.h"
#include <algorithm>
#include "SongStructure.h"
#include <cmath>
#include <set>

namespace reidom::engine {
namespace {
void require(bool condition, const juce::String& message) { if (!condition) throw message; }

void writeProjection(const juce::File& file, const juce::String& content) {
    if (file.loadFileAsString() == content) return;
    juce::TemporaryFile temporary(file);
    require(temporary.getFile().replaceWithText(content) && temporary.overwriteTargetFileWithTemporary(),
        "Cannot publish " + file.getFileName());
}

juce::var rule(const char* type, double minimum = 0, double maximum = 100000) {
    return object({{"type", type}, {"minimum", minimum}, {"maximum", maximum}});
}
juce::var instrumentChoices() {
    auto choices = reidom::audio::starterInstrumentIds();
    for (const auto* name : {"piano", "lead", "guitar", "bass", "pad", "drums", "sampler", "soundfont"})
        choices.add(juce::var(name));
    return juce::var(choices);
}
juce::var schemaFor(const juce::String& target) {
    if (target == "soundfont") return object({{"pack_id",rule("string",1,128)},{"preset",rule("integer",0,16511)}});
    if (target == "master") return object({{"room_return",rule("number",0,1)},{"room_size",rule("number",0,1)},
        {"bus_effects",rule("array")},{"limiter",rule("boolean")},{"bus_gains",rule("array")},{"volume",rule("number",0,1.5)},{"mute",rule("boolean")}});
    if (target == "eq") return object({{"enabled",rule("boolean")},{"low_gain_db",rule("number",-12,12)},{"mid_gain_db",rule("number",-12,12)},{"high_gain_db",rule("number",-12,12)}});
    if (target == "compressor") return object({{"enabled",rule("boolean")},{"threshold_db",rule("number",-48,0)},{"ratio",rule("number",1,12)}});
    if (target == "delay") return object({{"enabled",rule("boolean")},{"time_ms",rule("number",20,1500)},{"feedback",rule("number",0,0.82)},{"mix",rule("number",0,0.65)}});
    if (target == "reverb") return object({{"enabled",rule("boolean")},{"room_size",rule("number",0,1)},{"mix",rule("number",0,0.65)}});
    if (target == "effects") {
        auto fields = object({});
        for (const auto* effect : {"eq","compressor","delay","reverb"})
            fields.getDynamicObject()->setProperty(effect,object({{"type","object"},{"properties",schemaFor(effect)}}));
        return fields;
    }
    if (target == "song") return object({
        {"name",rule("string",1,120)},{"tempo",rule("number",20,300)},{"numerator",rule("integer",1,32)},{"denominator",rule("integer",1,32)},
        {"tempo_map",object({{"type","array"},{"description","Ordered [{start_beats,bpm}], starting at beat 0, maximum 512"}})},
        {"time_signatures",object({{"type","array"},{"description","Ordered [{start_beats,numerator,denominator}], starting at beat 0; every change is at a bar boundary, maximum 512"}})},
        {"key_signature",object({{"type","string"},{"enum",songKeyOptions()}})},{"master",object({{"type","object"},{"properties",schemaFor("master")}})}});
    if (target == "sections" || target == "markers" || target == "chords") {
        auto definition = object({{"id",rule("string",1,80)},{"name",rule("string",1,target == "chords" ? 32 : 80)},{"start_beats",rule("number")}});
        if (target != "markers") definition.getDynamicObject()->setProperty("duration_beats",rule("number",0.03125));
        return definition;
    }
    if (target == "vibrato") return object({{"rate_hz",rule("number",1,12)},
        {"delay_ms",rule("number",0,5000)},{"depth_cents",rule("number",0,100)}});
    if (target == "performance") return object({
        {"ending",rule("string",1,8)},{"dynamics",rule("array")},{"articulation",rule("string",1,64)},
        {"voice_id",rule("string",1,80)},{"transition_ms",rule("number",5,200)},
        {"legato",rule("boolean")},{"glide_ms",rule("number",0,1000)},{"gate",rule("number",.1,1)},
        {"sustain_beats",rule("number",0,8)},{"expression",rule("array")},{"pitch_bend",rule("array")},
        {"modulation",rule("array")},{"aftertouch",rule("array")},
        {"vibrato",object({{"type","object"},{"properties",schemaFor("vibrato")}})}});
    if (target == "tracks") return object({
        {"id", rule("string", 1, 80)}, {"name", rule("string", 1, 80)},
        {"instrument", object({{"type", "string"}, {"enum", instrumentChoices()}})},
        {"soundfont",object({{"type","object"},{"properties",schemaFor("soundfont")},
            {"description","Installed pack_id and preset together; use instrument soundfont. No paths or embedded data."}})},
        {"volume", rule("number", 0, 1.5)}, {"pan", rule("number", -1, 1)},
        {"mute", rule("boolean")}, {"solo", rule("boolean")},
        {"gain_fades", rule("array")},
        {"bus",rule("integer",0,4)},{"room_send",rule("number",0,1)},{"articulation_map",rule("array")},
        {"monophonic",rule("boolean")},{"voice_curves",rule("array")},
        {"gain_points", rule("array")},
        {"effects",object({{"type","object"},{"properties",schemaFor("effects")}})}});
    if (target == "clips") return object({
        {"id", rule("string", 1, 80)}, {"track_id", rule("string", 1, 80)}, {"name", rule("string", 1, 80)},
        {"start_beats", rule("number")}, {"duration_beats", rule("number", 0.03125)}, {"notes", rule("array")}});
    return object({{"id", rule("string", 1, 80)}, {"pitch", rule("integer", 0, 127)},
        {"performance",object({{"type","object"},{"properties",schemaFor("performance")}})},
        {"velocity", rule("integer", 1, 127)}, {"channel",rule("integer",1,16)}, {"start_beats", rule("number")},
        {"split_id",rule("string",1,80)}, {"duration_beats", rule("number", kSplitTolerance)}});
}

void check(const juce::var& value, const juce::String& target, bool complete) {
    const auto* fields = value.getDynamicObject();
    require(fields != nullptr, target + ": expected object");
    const auto schema = schemaFor(target);
    for (const auto& field : fields->getProperties()) {
        const auto name = field.name.toString();
        const auto definition = property(schema, name.toRawUTF8());
        require(!definition.isVoid(), target + "/" + name + ": unknown field");
        const auto type = stringProperty(definition, "type");
        const auto& item = field.value;
        if (type == "string") {
            require(item.isString(), name + ": expected string");
            const auto length = item.toString().length();
            require(length >= doubleProperty(definition, "minimum", 1) && length <= doubleProperty(definition, "maximum", 80), name + ": invalid length");
            const auto choices = property(definition, "enum");
            if (choices.isArray()) require(choices.getArray()->contains(item), name + ": unsupported value");
        } else if (type == "object") check(item,name,false);
        else if (type == "boolean") require(item.isBool(), name + ": expected boolean");
        else if (type == "array") require(item.isArray() && item.getArray()->size() <= 16384, name + ": expected array, max 16384");
        else {
            require(item.isInt() || item.isInt64() || item.isDouble(), name + ": expected number");
            const auto number = static_cast<double>(item);
            require(std::isfinite(number) && number >= doubleProperty(definition, "minimum") && number <= doubleProperty(definition, "maximum"), name + ": out of range");
            require(type != "integer" || std::floor(number) == number, name + ": expected integer");
        }
    }
    if (complete) {
        auto required = (target == "sections" || target == "chords") ? juce::StringArray{"id","name","start_beats","duration_beats"} :
            target == "markers" ? juce::StringArray{"id","name","start_beats"} :
            target == "tracks" ? juce::StringArray{"id", "name", "instrument"} :
            target == "clips" ? juce::StringArray{"id", "track_id", "name", "start_beats", "duration_beats", "notes"} :
            juce::StringArray{"id", "pitch", "velocity", "start_beats", "duration_beats"};
        for (const auto& key : required) require(!property(value, key.toRawUTF8()).isVoid(), target + "/" + key + ": required");
    }
}

void merge(juce::DynamicObject& destination, const juce::DynamicObject& fields) {
    for (const auto& field : fields.getProperties()) {
        auto* existing = destination.getProperty(field.name).getDynamicObject();
        const auto* nested = field.value.getDynamicObject();
        // Merge JSON objects by key; arrays (including timing maps) are replacement values.
        if (existing && nested && field.name.toString() != "performance") merge(*existing, *nested);
        else destination.setProperty(field.name, field.value.clone());
    }
}
}

juce::var ReidomEngine::editState() const {
    return object({{"mode", manualEditing_ ? "manual" : "ai"}, {"edit_epoch", editEpoch_}});
}

juce::var ReidomEngine::editMode(const juce::var& request) {
    if (stringProperty(request, "source") != "user") return error("mode_owner", "Only the user can switch edit mode");
    const auto mode = stringProperty(request, "mode");
    if (mode != "manual" && mode != "ai") return error("invalid_mode", "Expected manual or ai");
    if (recording_.load()) return error("recording_active", "Stop recording before switching mode");
    if (manualEditing_ != (mode == "manual")) {
        if (mode=="ai") closeVst3Editors();
        manualEditing_ = mode == "manual"; ++editEpoch_;
        previewNote_.store(nullptr);
    }
    return ok(snapshotBundle());
}

juce::var ReidomEngine::document() const {
    return document(project_, editEpoch_, manualEditing_);
}

juce::var ReidomEngine::document(const ProjectState& project, int64_t epoch, bool manual) {
    const auto ids = [](const auto& values) {
        return array(std::vector<juce::var>(values.begin(), values.end()));
    };
    std::vector<juce::var> tracks, clips;
    for (const auto& track : project.tracks) {
        auto item = object({
        {"id", track.id}, {"name", track.name}, {"instrument", track.instrument},
        {"monophonic",track.voices.monophonic},{"voice_curves",voiceCurves(track)},
            {"bus",track.routing.group},{"room_send",track.routing.send},{"articulation_map",switchMap(track)},
        {"volume", track.volume}, {"pan", track.pan}, {"mute", track.mute}, {"solo", track.solo},
        {"gain_fades",reidom::audio::gainFadesVar(track.gainFades)},
        {"gain_points",reidom::audio::gainPointsVar(track.gainPoints)}, {"effects",effectSettingsVar(track.effects)}});
        if (track.soundFont.packId.isNotEmpty())
            item.getDynamicObject()->setProperty("soundfont",object({{"pack_id",track.soundFont.packId},{"preset",track.soundFont.packPreset}}));
        tracks.push_back(item);
    }
    for (const auto& clip : project.clips) {
        std::vector<juce::var> notes;
        for (const auto& note : clip.notes) notes.push_back(noteAttributes(object({{"id", note.id}, {"pitch", note.pitch},
            {"velocity", note.velocity}, {"channel",note.channel}, {"start_beats", note.start}, {"duration_beats", note.duration}}),note));
        clips.push_back(object({{"id", clip.id}, {"track_id", clip.trackId}, {"name", clip.name},
            {"start_beats", clip.start}, {"duration_beats", clip.duration}, {"notes", array(notes)}}));
    }
    return object({{"schema", "reidom-edit-document/v1"}, {"project_id", project.id},
        {"revision", project.revision}, {"edit_epoch", epoch}, {"mode", manual ? "manual" : "ai"},
        {"selection", object({
            {"track_ids", ids(project.selectedTrackIds)},
            {"clip_ids", ids(project.selectedClipIds)},
            {"note_ids", ids(project.selectedNoteIds)},
            {"range", object({{"start_beats", project.selectionStartBeat}, {"end_beats", project.selectionEndBeat}})}})},
        {"song", object({{"name",project.name},{"tempo",project.transport.tempo},{"numerator",project.numerator},{"denominator",project.denominator},
            {"tempo_map",tempoMapVar(project)},{"time_signatures",timeSignaturesVar(project)},
            {"key_signature",project.keySignature},
            {"master",masterSettings(project.master)},
            {"sections",project.sections.clone()},{"markers",project.markers.clone()},{"chords",project.chords.clone()},{"tracks",array(tracks)},{"clips",array(clips)}})}});
}

void ReidomEngine::publishDocument() const {
    const auto directory = juce::SystemStats::getEnvironmentVariable("REIDOM_DOCUMENT_DIR", "");
    if (directory.isEmpty()) return;
    const juce::File root(directory);
    require(root.createDirectory().wasOk(), "Cannot create project document directory");
    writeProjection(root.getChildFile("schema.json"), juce::JSON::toString(object({
        {"song", schemaFor("song")}, {"tracks", schemaFor("tracks")},
        {"clips",schemaFor("clips")},{"notes",schemaFor("notes")},{"sections",schemaFor("sections")},
        {"markers",schemaFor("markers")},{"chords",schemaFor("chords")}}),false));
    writeProjection(root.getChildFile("current.json"), juce::JSON::toString(document(), false));
}

bool ReidomEngine::authorizedAgent(const juce::var& request) const {
    const auto token = stringProperty(request, "_connection_token");
    const auto length = agentToken_.getNumBytesAsUTF8();
    if (length != 64 || token.getNumBytesAsUTF8() != length) return false;
    unsigned difference = 0;
    for (size_t i = 0; i < length; ++i)
        difference |= static_cast<unsigned char>(token.toRawUTF8()[i] ^ agentToken_.toRawUTF8()[i]);
    return difference == 0;
}

juce::var ReidomEngine::editDocument(const juce::var& request) {
    const auto external = boolProperty(request, "_external");
    if (external && !authorizedAgent(request))
        return error("connection_inactive", "Reidom is not reachable with these connection credentials");
    if (manualEditing_) return error("manual_edit_active", "AI writing is blocked during manual editing. Do not retry until user finishes.");
    if (project_.transport.recording) return error("recording_active", "Stop recording before changing the project");
    if (external && stringProperty(request, "project_id") != project_.id) return editLibraryProject(request);
    const auto commandId = stringProperty(request, "request_id");
    const auto duplicate = std::find_if(log_.begin(), log_.end(), [&](const auto& entry) { return entry.idempotencyKey == commandId; });
    if (duplicate != log_.end()) return error("duplicate_request", "This request_id already committed; read current.json");
    ProjectState next;
    const auto plan = applyDocumentChanges(project_, request, editEpoch_, next);
    if (!boolProperty(plan, "ok") || !boolProperty(property(plan, "result"), "applied")) return plan;
    const auto before = project_;
    project_ = std::move(next);
    try { publishDocument(); }
    catch (const juce::String& failure) {
        project_ = before;
        return error("publication_failed", failure);
    }
    if (external) {
        const auto saved = saveLibrary(property(exportProject(), "result"), object({
            {"command_id", commandId}, {"reason", stringProperty(request, "reason")},
            {"base_revision", before.revision}, {"result_revision", project_.revision},
        }));
        if (!boolProperty(saved, "ok")) {
            project_ = before;
            try { publishDocument(); }
            catch (const juce::String& failure) { juce::Logger::writeToLog(failure); }
            return saved;
        }
        property(plan, "result").getDynamicObject()->setProperty("target", "live");
        property(plan, "result").getDynamicObject()->setProperty("index_updated", boolProperty(property(saved, "result"), "index_updated"));
    }
    undo_.push_back(before); redo_.clear(); rebuildAudioSnapshot();
    log_.push_back({commandId, commandId, external ? "mcp" : "ai", "document.edit", stringProperty(request, "reason"), before.revision, project_.revision});
    return plan;
}

juce::var ReidomEngine::applyDocumentChanges(const ProjectState& project, const juce::var& request,
                                              int64_t epoch, ProjectState& result) {
    const auto mode = stringProperty(request, "mode", "commit");
    if (mode != "validate" && mode != "commit") return error("invalid_mode", "Use validate or commit");
    if (stringProperty(request, "project_id") != project.id ||
        doubleProperty(request, "expected_revision", -1) != static_cast<double>(project.revision) ||
        doubleProperty(request, "edit_epoch", -1) != static_cast<double>(epoch))
        return error("revision_conflict", "Read the target project again: project, revision or edit epoch changed");
    if (stringProperty(request, "request_id").isEmpty())
        return error("request_id_required", "request_id is required");
    const auto changes = property(request, "changes");
    if (!changes.isArray() || changes.getArray()->isEmpty() || changes.getArray()->size() > 128)
        return error("invalid_changes", "changes requires 1..128 operations");
    auto song = property(document(project, epoch, false), "song");
    std::set<juce::String> bindFonts;
    bool initialTempo=false, initialMeter=false, tempoMap=false, meterMap=false;
    try {
        for (const auto& change : *changes.getArray()) {
            const auto* operation = change.getDynamicObject();
            require(operation != nullptr, "change must be object");
            for (const auto& field : operation->getProperties())
                require(juce::StringArray{"op", "target", "clip_id", "fields", "items", "ids"}.contains(field.name.toString()), "unknown change field " + field.name.toString());
            const auto target = stringProperty(change, "target");
            const auto op = stringProperty(change, "op");
            if (target == "song") {
                require(op == "merge", "song only supports merge");
                const auto fields = property(change, "fields");
                check(fields, "song", false);
                initialTempo |= !property(fields,"tempo").isVoid();
                initialMeter |= !property(fields,"numerator").isVoid() || !property(fields,"denominator").isVoid();
                tempoMap |= !property(fields,"tempo_map").isVoid();
                meterMap |= !property(fields,"time_signatures").isVoid();
                merge(*song.getDynamicObject(), *fields.getDynamicObject()); continue;
            }
            require(target == "tracks" || target == "clips" || target == "notes" || target == "sections" || target == "markers" || target == "chords", "unknown target");
            if(op=="transform") {
                require(target=="notes" && property(change,"items").isVoid(),"Transform requires notes, ids and fields");
                auto clips=property(song,"clips");
                auto* rows=clips.getArray();
                const auto id=stringProperty(change,"clip_id");
                auto* source=std::find_if(rows->begin(),rows->end(),[&](const auto& c){return stringProperty(c,"id")==id;});
                require(source!=rows->end(),"Unknown transform clip");
                check(*source,"clips",true);
                Clip clip;
                clip.start=doubleProperty(*source,"start_beats");
                clip.duration=doubleProperty(*source,"duration_beats");
                auto entries=property(*source,"notes");
                for(const auto& value:*entries.getArray()) {
                    check(value,"notes",true);
                    Note n{stringProperty(value,"id"),intProperty(value,"pitch"),doubleProperty(value,"start_beats"),
                           doubleProperty(value,"duration_beats"),intProperty(value,"velocity")};
                    n.channel=intProperty(value,"channel",1);
                    n.splitId=stringProperty(value,"split_id");
                    if(auto failure=audio::readPerformance(property(value,"performance"),n.performance)) throw *failure;
                    clip.notes.push_back(std::move(n));
                }
                if(auto failure=transformNotes(clip,property(change,"ids"),property(change,"fields"))) throw *failure;
                size_t i=0;
                for(auto& value:*entries.getArray()) {
                    const auto& n=clip.notes[i++];
                    auto* obj=value.getDynamicObject();
                    obj->setProperty("start_beats",n.start);
                    obj->setProperty("duration_beats",n.duration);
                    obj->setProperty("velocity",n.velocity);
                    if(n.performance) obj->setProperty("performance",n.performance->json.clone());
                }
                continue;
            }
            auto collection = property(song, target.toRawUTF8());
            if (target == "notes") {
                auto clips = property(song, "clips");
                for (auto& clip : *clips.getArray())
                    if (stringProperty(clip, "id") == stringProperty(change, "clip_id")) collection = property(clip, "notes");
            }
            require(collection.isArray(), "unknown clip_id or collection");
            auto* items = collection.getArray();
            const auto incoming = property(change, op == "upsert" ? "items" : "ids");
            require((op == "upsert" || op == "remove") && incoming.isArray(), "Expected upsert/items or remove/ids");
            std::set<juce::String> batchIds;
            for (const auto& item : *incoming.getArray()) {
                const auto id = op == "upsert" ? stringProperty(item, "id") : item.toString();
                require(id.isNotEmpty() && batchIds.insert(id).second, "Missing or duplicate operation id");
                int index = -1;
                for (int i = 0; i < items->size(); ++i) if (stringProperty(items->getReference(i), "id") == id) { index = i; break; }
                if (op == "remove") { require(item.isString() && index >= 0, "Unknown remove id " + id); items->remove(index); }
                else {
                    check(item, target, index < 0);
                    if (target == "tracks") {
                        const auto font = property(item,"soundfont");
                        const auto instrument = stringProperty(item,"instrument");
                        if (font.isObject()) {
                            require(stringProperty(font,"pack_id").isNotEmpty() && !property(font,"preset").isVoid(),
                                "soundfont requires pack_id and preset");
                            require(instrument.isEmpty() || instrument=="soundfont","Expected instrument soundfont");
                            bindFonts.insert(id);
                        } else if (instrument.isNotEmpty() && instrument!="soundfont") bindFonts.erase(id);
                    }
                    if (index < 0) items->add(item.clone());
                    else merge(*items->getReference(index).getDynamicObject(), *item.getDynamicObject());
                }
            }
        }
        ProjectState next = project;
        next.name = stringProperty(song, "name"); next.transport.tempo = doubleProperty(song, "tempo");
        next.keySignature = stringProperty(song,"key_signature",project.keySignature);
        require(readBusSettings(property(song,"master"),next.master.bus),"Invalid master limiter, room settings or four-group mix");
        next.master.volume=doubleProperty(property(song,"master"),"volume",1);
        next.master.mute=boolProperty(property(song,"master"),"mute");
        next.numerator = intProperty(song,"numerator",4); next.denominator = intProperty(song,"denominator",4);
        require(!(initialTempo && tempoMap) && !(initialMeter && meterMap), "Use either initial timing fields or the corresponding full map, not both");
        if (auto failure = readProjectTiming(tempoMap ? property(song,"tempo_map") : juce::var{},
                meterMap ? property(song,"time_signatures") : juce::var{},next)) throw *failure;
        next.sections = property(song,"sections").clone(); next.markers = property(song,"markers").clone();
        next.chords = property(song,"chords").clone();
        if (auto failure = validateSections(next.sections)) throw *failure;
        if (auto failure = validateMarkers(next.markers)) throw *failure;
        if (auto failure = validateChords(next.chords)) throw *failure;
        next.tracks.clear(); next.clips.clear();
        next.selectedTrackIds.clear(); next.selectedClipIds.clear(); next.selectedNoteIds.clear();
        auto tracks = property(song, "tracks"), clips = property(song, "clips");
        require(tracks.getArray()->size() <= 64 && clips.getArray()->size() <= 2048, "Track/clip budget exceeded");
        std::set<juce::String> trackIds, clipIds, noteIds;
        for (const auto& item : *tracks.getArray()) {
            // Existing imported instruments may retain their original engine preset names.
            const auto id = stringProperty(item, "id");
            require(trackIds.insert(id).second, "Duplicate track id");
            Track track;
            const auto previous = std::ranges::find(project.tracks, id, &Track::id);
            if (previous != project.tracks.end()) track = *previous;
            else {
                track.color = colorForTrack(static_cast<int>(next.tracks.size()));
                track.role = stringProperty(item, "instrument");
            }
            track.id = id; track.name = stringProperty(item, "name"); track.instrument = stringProperty(item, "instrument");
            if (track.instrument == "sampler") require(track.sampler.source != nullptr, "An audio sample must be attached manually");
            else track.sampler = {};
            if (track.instrument!="drums" && track.instrument!="drum-kit") track.drumSamples = {};
            if (bindFonts.contains(id)) {
                require(track.instrument=="soundfont","Set instrument to soundfont when binding a pack");
                if (auto failure=reidom::audio::readSoundFont(property(item,"soundfont"),track.soundFont))
                    throw id + ": " + *failure;
            } else if (track.instrument=="soundfont")
                require(track.soundFont.bank!=nullptr,"Supply soundfont.pack_id and soundfont.preset");
            else track.soundFont={};
            track.volume = doubleProperty(item, "volume", 0.85); track.pan = doubleProperty(item, "pan");
            track.mute = boolProperty(item, "mute"); track.solo = boolProperty(item, "solo");
            require(readVoices(item,track.voices),"Invalid monophonic mode or voice curves");
            require(readRouting(item,track),"Invalid track bus, room send or articulation map");
            readEffectSettings(track.effects,property(item,"effects"));
            if (const auto fades = property(item, "gain_fades"); !fades.isVoid())
                if (auto failure = reidom::audio::readGainFades(fades, track.gainFades)) throw *failure;
            if (const auto points = property(item, "gain_points"); !points.isVoid())
                if (auto failure = reidom::audio::readGainPoints(points, track.gainPoints)) throw *failure;
            next.tracks.push_back(track);
        }
        for (const auto& item : *clips.getArray()) {
            check(item, "clips", true);
            Clip clip;
            clip.id = stringProperty(item, "id"); clip.trackId = stringProperty(item, "track_id"); clip.name = stringProperty(item, "name");
            clip.start = doubleProperty(item, "start_beats"); clip.duration = doubleProperty(item, "duration_beats");
            require(clipIds.insert(clip.id).second && trackIds.contains(clip.trackId), "Duplicate clip or unknown track_id");
            const auto notes = property(item, "notes");
            for (const auto& value : *notes.getArray()) {
                check(value, "notes", true);
                Note note{stringProperty(value, "id"), intProperty(value, "pitch"), doubleProperty(value, "start_beats"), doubleProperty(value, "duration_beats"), intProperty(value, "velocity")};
                note.channel = intProperty(value,"channel",1);
                note.splitId = stringProperty(value,"split_id");
                require(note.splitId.isNotEmpty() || note.duration >= kMinimumNoteBeats, "Note duration below minimum");
                if (auto failure = audio::readPerformance(property(value,"performance"),note.performance))
                    require(false,*failure);
                require(noteIds.insert(note.id).second && noteIds.size() <= 65536, "Duplicate note id or note budget exceeded");
                require(note.start >= clip.start && note.start < clip.start + clip.duration, "Note start is outside clip; use absolute beats");
                clip.notes.push_back(note);
            }
            next.clips.push_back(clip);
        }
        if (mode == "validate")
            return ok(object({{"project_id", project.id}, {"revision", project.revision},
                {"edit_epoch", epoch}, {"validated", true}, {"applied", false}}));
        if (project.revision >= 9007199254740990LL)
            return error("revision_limit", "Project revision is at the supported limit");
        next.revision = project.revision + 1;
        result = std::move(next);
        return ok(object({{"project_id", project.id}, {"revision", result.revision}, {"edit_epoch", epoch}, {"applied", true}}));
    } catch (const juce::String& failure) {
        return error("document_rejected", failure + "; batch not saved, revision unchanged");
    }
}
}
