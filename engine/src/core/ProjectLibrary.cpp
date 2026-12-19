#include "ReidomEngine.h"

#include <algorithm>
#include <cmath>
#include <set>

namespace reidom::engine {
namespace {
constexpr int kArchiveEpoch = 0;
constexpr int kAuditLimit = 128;

juce::String libraryKey(const juce::String& id) {
    const auto size = id.getNumBytesAsUTF8();
    if (size == 0 || size > 128 || id == "empty") return {};
    constexpr auto digits = "0123456789abcdef";
    juce::String result;
    for (size_t i = 0; i < size; ++i) {
        const auto byte = static_cast<unsigned char>(id.toRawUTF8()[i]);
        result += juce::String::charToString(digits[byte >> 4]);
        result += juce::String::charToString(digits[byte & 15]);
    }
    return result;
}

juce::var projectOf(const juce::var& entry) {
    return property(property(entry, "document"), "project");
}

juce::var readEntry(const juce::File& file) {
    if (!file.existsAsFile() || file.getSize() > 64 * 1024 * 1024) return {};
    const auto entry = juce::JSON::parse(file);
    const auto id = stringProperty(entry, "id");
    return libraryKey(id) == file.getFileNameWithoutExtension() && id.isNotEmpty() &&
        stringProperty(projectOf(entry), "project_id") == id ? entry : juce::var{};
}

struct Archive {
    juce::File file;
    juce::var entry;
};

Archive readArchive(const juce::File& primary) {
    auto entry = readEntry(primary);
    if (entry.isObject()) return {primary, std::move(entry)};
    const auto backup = primary.withFileExtension(".bak");
    return {backup, readEntry(backup)};
}

bool writeJson(const juce::File& file, const juce::var& entry) {
    if (!file.getParentDirectory().createDirectory().wasOk()) return false;
    juce::TemporaryFile temporary(file);
    const auto text = juce::JSON::toString(entry, true);
    if (text.getNumBytesAsUTF8() > 64 * 1024 * 1024) return false;
    return temporary.getFile().replaceWithText(text) && temporary.overwriteTargetFileWithTemporary();
}

juce::var indexItem(const Archive& archive) {
    const auto project = projectOf(archive.entry);
    return object({
        {"id", property(archive.entry, "id")}, {"name", property(archive.entry, "name")},
        {"updated_at", property(archive.entry, "updated_at")}, {"track_count", property(archive.entry, "track_count")},
        {"revision", property(project, "revision")}, {"edit_epoch", kArchiveEpoch},
        {"archive_path", archive.file.getFullPathName()},
    });
}

const juce::Array<juce::var>& noHistory() {
    static const juce::Array<juce::var> empty;
    return empty;
}

const juce::Array<juce::var>& history(const juce::var& entry) {
    const auto* data = property(entry, "external_edits").getArray();
    return data ? *data : noHistory();
}
}

juce::var ReidomEngine::listLibrary() {
    const auto directory = juce::SystemStats::getEnvironmentVariable("REIDOM_LIBRARY_DIR", "");
    if (directory.isEmpty()) return error("library_unavailable", "Reidom project library is unavailable");
    if (!libraryIndexed_) {
        const juce::File root(directory);
        std::set<juce::File> files;
        for (const auto& file : root.findChildFiles(juce::File::findFiles, false)) {
            if (file.hasFileExtension("json;bak")) files.insert(file.withFileExtension(".json"));
        }
        for (const auto& file : files) {
            const auto archive = readArchive(file);
            if (archive.entry.isObject())
                libraryIndex_[stringProperty(archive.entry, "id")] = indexItem(archive);
        }
        libraryIndexed_ = true;
    }
    std::vector<juce::var> items;
    for (const auto& [id, item] : libraryIndex_) {
        juce::ignoreUnused(id);
        items.push_back(item);
    }
    std::ranges::stable_sort(items, [](const auto& a, const auto& b) {
        return doubleProperty(a, "updated_at") > doubleProperty(b, "updated_at");
    });
    return ok(array(items));
}

bool ReidomEngine::publishLibraryIndex() {
    const auto directory = juce::SystemStats::getEnvironmentVariable("REIDOM_DOCUMENT_DIR", "");
    if (directory.isEmpty()) return true;
    const auto listed = listLibrary();
    return boolProperty(listed, "ok") && writeJson(juce::File(directory).getChildFile("index.json"),
        object({{"schema", "reidom-library-index/v1"}, {"projects", property(listed, "result")}}));
}

juce::var ReidomEngine::saveLibrary(juce::var exported, const juce::var& record) {
    const auto directory = juce::SystemStats::getEnvironmentVariable("REIDOM_LIBRARY_DIR", "");
    const auto project = property(exported, "project");
    const auto id = stringProperty(project, "project_id");
    const auto key = libraryKey(id);
    if (directory.isEmpty() || key.isEmpty()) return error("invalid_project", "Cannot save library project");
    const auto file = juce::File(directory).getChildFile(key + ".json");
    const auto old = readArchive(file);
    const auto oldRevision = doubleProperty(projectOf(old.entry), "revision", -1);
    const auto revision = doubleProperty(project, "revision", -1);
    if (revision < oldRevision) return error("revision_conflict", "The library contains a newer version");
    const auto& oldHistory = history(old.entry);
    auto audit = juce::Array<juce::var>();
    const auto keep = record.isObject() ? kAuditLimit - 1 : kAuditLimit;
    for (int i = std::max(0, oldHistory.size() - keep); i < oldHistory.size(); ++i)
        audit.add(oldHistory[i]);
    if (record.isObject()) audit.add(record);
    const auto* tracks = property(project, "tracks").getArray();
    const auto entry = object({
        {"id", id}, {"name", property(project, "name")},
        {"updated_at", juce::Time::currentTimeMillis()}, {"track_count", tracks ? tracks->size() : 0},
        {"document", exported}, {"external_edits", juce::var(audit)},
    });
    // Keep the prior revision for recovery and for undoing the newest detached edit.
    if (old.file == file && revision != oldRevision && !writeJson(file.withFileExtension(".bak"), old.entry))
        return error("library_save_failed", "Cannot save the previous project revision");
    if (!writeJson(file, entry))
        return error("library_save_failed", "Cannot atomically save the project");
    ++libraryGeneration_;
    if (libraryIndexed_) libraryIndex_[id] = indexItem({file, entry});
    const auto indexed = publishLibraryIndex();
    if (!indexed) juce::Logger::writeToLog("Reidom: project saved but library index could not be published");
    return ok(object({{"saved", true}, {"id", id}, {"revision", property(project, "revision")}, {"index_updated", indexed}}));
}

juce::var ReidomEngine::projectLibrary(const juce::var& request) {
    const auto action = stringProperty(request, "action");
    if (action == "list") return listLibrary();
    if (action == "index")
        return publishLibraryIndex() ? ok(object({{"published", true}}))
                                     : error("publication_failed", "Cannot publish the library index");
    if (action == "save") return saveLibrary(property(exportProject(), "result"));
    if (action == "import") {
        const auto source = property(request, "project");
        ProjectState imported;
        const auto decoded = decodeProject(source, imported);
        if (!boolProperty(decoded, "ok")) return decoded;
        const auto directory = juce::SystemStats::getEnvironmentVariable("REIDOM_LIBRARY_DIR", "");
        if (directory.isEmpty()) return error("library_unavailable", "Reidom project library is unavailable");
        const juce::File root(directory);
        const auto conflicts = [&](const juce::String& id) {
            const auto key = libraryKey(id);
            if (key.isEmpty() || id == project_.id) return true;
            const auto path = root.getChildFile(key + ".json");
            return path.exists() || path.withFileExtension(".bak").exists();
        };
        if (conflicts(imported.id)) {
            do { imported.id = newId("imported"); } while (conflicts(imported.id));
            imported.name = imported.name.substring(0, 102) + juce::String::fromUTF8("（导入副本）");
            imported.revision = 0;
        }
        auto saved = saveLibrary(libraryExport(imported, property(source,"transport").clone()));
        if (boolProperty(saved, "ok")) {
            auto result = property(saved, "result");
            result.getDynamicObject()->setProperty("name", imported.name);
        }
        return saved;
    }
    if (action != "open" && action != "recover") return error("invalid_action", "Unsupported project library action");
    if (project_.transport.recording) return error("recording_active", "Stop recording before switching projects");

    const auto directory = juce::SystemStats::getEnvironmentVariable("REIDOM_LIBRARY_DIR", "");
    const auto recovery = property(request, "project");
    const auto id = action == "recover" ? stringProperty(recovery, "project_id") : stringProperty(request, "id");
    const auto key = libraryKey(id);
    if (key.isEmpty() || directory.isEmpty()) return error("invalid_project", "Invalid library project");
    if (action == "open" && id == project_.id) return ok(snapshotBundle());
    const auto primary = juce::File(directory).getChildFile(key + ".json");
    const auto archive = readArchive(primary);
    const auto saved = projectOf(archive.entry);
    const auto useSaved = saved.isObject() && (action == "open" ||
        doubleProperty(saved, "revision") >= doubleProperty(recovery, "revision"));
    const auto target = useSaved ? saved : recovery;
    if (!target.isObject()) return error("project_not_found", "The project or its backup could not be read");
    ProjectState loaded;
    const auto decoded = decodeProject(target, loaded);
    if (!boolProperty(decoded, "ok")) return decoded;
    if (action == "open" && libraryKey(project_.id).isNotEmpty()) {
        const auto result = saveLibrary(property(exportProject(), "result"));
        if (!boolProperty(result, "ok")) return result;
    }
    const auto& audit = history(archive.entry);
    for (const auto& record : audit) {
        if (doubleProperty(record, "result_revision") > loaded.revision)
            return error("library_revision_invalid", "The saved project audit does not match its revision");
    }
    activateProject(std::move(loaded));
    for (const auto& record : audit) {
        const auto commandId = stringProperty(record, "command_id");
        log_.push_back({commandId, commandId, "mcp", stringProperty(record, "type", "document.edit"), stringProperty(record, "reason"),
            static_cast<int64_t>(doubleProperty(record, "base_revision")),
            static_cast<int64_t>(doubleProperty(record, "result_revision"))});
    }
    if (useSaved && archive.file == primary && !audit.isEmpty() &&
        stringProperty(audit.getLast(), "type", "document.edit") == "document.edit" &&
        doubleProperty(audit.getLast(), "result_revision") == project_.revision) {
        const auto previous = projectOf(readEntry(primary.withFileExtension(".bak")));
        if (previous.isObject() && doubleProperty(previous, "revision") == doubleProperty(audit.getLast(), "base_revision")) {
            ProjectState undo;
            if (boolProperty(decodeProject(previous, undo), "ok")) undo_.push_back(std::move(undo));
        }
    }
    try { publishDocument(); }
    catch (const juce::String& failure) { juce::Logger::writeToLog(failure); }
    return ok(snapshotBundle());
}

juce::var ReidomEngine::agentStatus(const juce::var& request) {
    if (!authorizedAgent(request))
        return error("connection_inactive", "Reidom is not reachable with these connection credentials");
    if (!publishLibraryIndex()) return error("publication_failed", "Cannot publish the library index");
    return ok(object({{"connected", true}, {"scope", "library"}}));
}

juce::var ReidomEngine::libraryExport(const ProjectState& project, juce::var transport) const {
    if (!transport.isObject()) transport = object({{"position", "001.1.1"}, {"position_beats", 0},
        {"loop", false}, {"loop_start_beats", 0}, {"loop_end_beats", 0}, {"punch", false},
        {"metronome", true}, {"sync", false}});
    transport.getDynamicObject()->setProperty("tempo", project.transport.tempo);
    transport.getDynamicObject()->setProperty("playing", false);
    transport.getDynamicObject()->setProperty("recording", false);
    return object({
        {"schema", "reidom-project-file/v1"}, {"file_name", project.name + ".reidom"},
        {"project", serializeProject(project, object({}), object({{"mode", "ai"}, {"edit_epoch", kArchiveEpoch}}), transport, true)},
    });
}

juce::var ReidomEngine::createLibraryProject(const juce::var& request) {
    if (!authorizedAgent(request))
        return error("connection_inactive", "Reidom is not reachable with these connection credentials");
    if (manualEditing_) return error("manual_edit_active", "AI writing is blocked during manual editing");
    if (project_.transport.recording) return error("recording_active", "Stop recording before creating a project");

    const auto id = stringProperty(request, "request_id");
    const auto name = stringProperty(request, "name").trim();
    const auto bpm = property(request, "tempo");
    const auto tempo = bpm.isVoid() ? 120.0 : doubleProperty(request, "tempo", -1);
    if (!property(request, "request_id").isString() || id.length() != 32 || !id.containsOnly("0123456789abcdef") ||
        !property(request, "name").isString() || name.isEmpty() || name.length() > 120 ||
        name.containsAnyOf("\r\n\t") || bpm.isBool() || !std::isfinite(tempo) || tempo < 20 || tempo > 300)
        return error("invalid_create", "Expected name, a 32-character lowercase hexadecimal request_id, and optional tempo from 20 to 300");

    const auto directory = juce::SystemStats::getEnvironmentVariable("REIDOM_LIBRARY_DIR", "");
    if (directory.isEmpty()) return error("library_unavailable", "Reidom project library is unavailable");
    // The ID is stable for this request across retries and desktop restarts.
    ProjectState project;
    project.id = "project-mcp-" + id;
    project.name = name;
    project.transport.tempo = tempo;
    const auto file = juce::File(directory).getChildFile(libraryKey(project.id) + ".json");
    const auto existing = readArchive(file);
    if (existing.entry.isObject()) {
        const auto saved = projectOf(existing.entry);
        return ok(object({{"created", false}, {"project_id", project.id}, {"name", property(saved, "name")},
            {"revision", property(saved, "revision")}, {"edit_epoch", kArchiveEpoch}, {"index_updated", publishLibraryIndex()}}));
    }
    if (file.exists() || file.withFileExtension(".bak").exists())
        return error("library_save_failed", "The project ID already exists but its archive could not be read");

    const auto saved = saveLibrary(libraryExport(project), object({{"command_id", id},
        {"type", "project.create"}, {"reason", "Created via MCP"}, {"base_revision", 0}, {"result_revision", 0}}));
    if (!boolProperty(saved, "ok")) return saved;
    return ok(object({{"created", true}, {"project_id", project.id}, {"name", name}, {"revision", 0},
        {"edit_epoch", kArchiveEpoch}, {"index_updated", boolProperty(property(saved, "result"), "index_updated")}}));
}

juce::var ReidomEngine::reviewLibraryProject(const juce::var& request) {
    if (!authorizedAgent(request)) return error("connection_inactive", "Unauthorized review request");
    const auto id = stringProperty(request, "project_id");
    const auto expected = property(request, "expected_revision");
    if (libraryKey(id).isEmpty() || !(expected.isInt() || expected.isInt64()))
        return error("invalid_request","Provide project_id and expected_revision");
    auto review = [&](const ProjectState& state) {
        if (state.id != id || state.revision != static_cast<juce::int64>(expected))
            return error("revision_conflict","Read the latest project before reviewing");
        return reviewArrangement(state,request);
    };
    if (project_.id == id) return review(project_);
    const auto directory = juce::SystemStats::getEnvironmentVariable("REIDOM_LIBRARY_DIR", "");
    if (directory.isEmpty()) return error("library_unavailable","No project library");
    const auto archive = readArchive(juce::File(directory).getChildFile(libraryKey(id) + ".json"));
    if (!archive.entry.isObject()) return error("project_not_found","Cannot read project or backup");
    ProjectState saved;
    const auto decoded = decodeProject(projectOf(archive.entry),saved);
    return boolProperty(decoded,"ok") ? review(saved) : decoded;
}

juce::var ReidomEngine::editLibraryProject(const juce::var& request) {
    const auto directory = juce::SystemStats::getEnvironmentVariable("REIDOM_LIBRARY_DIR", "");
    const auto key = libraryKey(stringProperty(request, "project_id"));
    if (directory.isEmpty() || key.isEmpty()) return error("project_not_found", "Select a project from the Reidom library");
    const auto archive = readArchive(juce::File(directory).getChildFile(key + ".json"));
    if (!archive.entry.isObject()) return error("project_not_found", "The project or its backup could not be read");
    const auto commandId = stringProperty(request, "request_id");
    for (const auto& record : history(archive.entry)) {
        if (stringProperty(record, "command_id") == commandId)
            return error("duplicate_request", "This request_id already committed; reread the saved project");
    }
    const auto project = projectOf(archive.entry);
    ProjectState saved, next;
    const auto decoded = decodeProject(project, saved);
    if (!boolProperty(decoded, "ok")) return decoded;
    auto plan = applyDocumentChanges(saved, request, kArchiveEpoch, next);
    if (!boolProperty(plan, "ok") || !boolProperty(property(plan, "result"), "applied")) return plan;
    const auto result = saveLibrary(libraryExport(next, property(project, "transport").clone()),
        object({{"command_id", commandId}, {"reason", stringProperty(request, "reason")},
        {"base_revision", saved.revision}, {"result_revision", next.revision}}));
    if (!boolProperty(result, "ok")) return result;
    auto* receipt = property(plan, "result").getDynamicObject();
    receipt->setProperty("target", "library");
    receipt->setProperty("index_updated", boolProperty(property(result, "result"), "index_updated"));
    return plan;
}
}
