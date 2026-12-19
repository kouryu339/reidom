#include "OfflineRenderer.h"
#include "Loudness.h"
#include "../core/ReidomEngine.h"
#include "NoteSchedule.h"
#include <algorithm>
#include <cmath>
#include <filesystem>

namespace reidom::audio {
namespace {
std::filesystem::path nativePath(const juce::File& file) {
    return std::filesystem::u8path(file.getFullPathName().toStdString());
}

class RenderFiles {
public:
    RenderFiles(const RenderJob& job, const RenderOptions& options)
        : target_(job.path), options_(options), stage_(target_.getSiblingFile(".reidom-render-" + job.id)) {}

    ~RenderFiles() {
        writers.clear();
        if (!ownsStage_) return;
        for (const auto& file : stagedFiles_) file.deleteFile();
        stage_.deleteFile(); // Never recursively remove a user directory.
    }

    void open() {
        if (options_.stems.empty()) {
            mix_.emplace(target_);
            addWriter(mix_->getFile());
            return;
        }
        std::error_code failure;
        ownsStage_ = std::filesystem::create_directory(nativePath(stage_), failure);
        if (!ownsStage_) throw juce::String("Cannot create the temporary stem folder");
        for (const auto& stem : options_.stems) {
            auto file = stage_.getChildFile(stem.fileName);
            stagedFiles_.push_back(file);
            addWriter(file);
        }
    }

    void finishWriters() {
        for (const auto& writer : writers)
            if (!writer->flush()) throw juce::String("WAV finalization failed; check free disk space");
        writers.clear();
    }

    void publish() {
        if (mix_) {
            if (!mix_->overwriteTargetFileWithTemporary())
                throw juce::String("Cannot finish WAV file; the original destination was preserved where possible");
            return;
        }
        if (target_.exists()) throw juce::String("The export folder already exists; no files were replaced");
        std::error_code failure;
        std::filesystem::rename(nativePath(stage_), nativePath(target_), failure);
        if (failure) throw juce::String("Cannot publish the stem folder");
        ownsStage_ = false;
    }

    std::vector<std::unique_ptr<juce::AudioFormatWriter>> writers;

private:
    void addWriter(const juce::File& file) {
        std::unique_ptr<juce::OutputStream> stream = file.createOutputStream();
        juce::WavAudioFormat format;
        auto writer = format.createWriterFor(stream, juce::AudioFormatWriterOptions{}
            .withSampleRate(options_.sampleRate).withNumChannels(2).withBitsPerSample(options_.bitDepth));
        if (!writer) throw juce::String("Cannot open WAV output file");
        writers.push_back(std::move(writer));
    }

    juce::File target_;
    const RenderOptions& options_;
    juce::File stage_;
    std::optional<juce::TemporaryFile> mix_;
    std::vector<juce::File> stagedFiles_;
    bool ownsStage_ = false;
};
} // namespace

void renderToFile(std::stop_token stop, std::shared_ptr<RenderJob> job,
                  std::shared_ptr<const engine::AudioSnapshot> snapshot, RenderOptions options,
                  Oscillator oscillator) {
    try {
        RenderFiles files(*job, options);
        files.open();
        const auto& timeline = snapshot->timeline;
        const auto from = timeline.secondsAt(options.startBeat), to = timeline.secondsAt(options.endBeat);
        const auto frames = static_cast<int64_t>(std::ceil(
            (to - from + options.tailSeconds) *
            options.sampleRate));
        constexpr int blockSize = 1024;
        juce::AudioBuffer<float> mix(2, blockSize), scratch(2, blockSize);
        std::vector<TrackEffectProcessor> processors(snapshot->tracks.size());
        std::vector<std::shared_ptr<Vst3Live>> fx(snapshot->tracks.size()), synth(snapshot->tracks.size());
        std::vector<std::unique_ptr<vst3::NoteGate>> gates(snapshot->tracks.size());
        std::vector<vst3::Delay> alignment(snapshot->tracks.size());
        int latency=0;
        std::vector<int> stemForTrack(snapshot->tracks.size(), -1);
        std::array<double,blockSize> beats{};
        for (std::size_t i = 0; i < options.stems.size(); ++i)
            stemForTrack[options.stems[i].trackIndex] = static_cast<int>(i);
        for (std::size_t i = 0; i < processors.size(); ++i) {
            if (!snapshot->tracks[i].audible || (job->stems && stemForTrack[i] < 0)) continue;
            processors[i].prepare(options.sampleRate);
            processors[i].configure(snapshot->tracks[i].effects);
            const auto& track=snapshot->tracks[i];
            if (track.vst3Instrument.id.isNotEmpty() && !track.vst3Instrument.bypass) {
                if (!track.instrument) throw juce::String("Reconnect or bypass the VST3 instrument before exporting");
                auto config=track.instrument->grant().clone();
                config.getDynamicObject()->setProperty("offline",true);
                juce::String failure;
                synth[i]=Vst3Live::start(config,track.vst3Instrument,options.sampleRate,failure);
                if (!synth[i]) throw failure;
                gates[i]=std::make_unique<vst3::NoteGate>();
            }
            if (track.vst3.id.isNotEmpty() && !track.vst3.bypass) {
                if (!track.insert) throw juce::String("Reconnect or bypass the VST3 effect before exporting");
                auto config=track.insert->grant().clone();
                config.getDynamicObject()->setProperty("offline",true);
                juce::String failure;
                fx[i]=Vst3Live::start(config,track.vst3,options.sampleRate,failure);
                if (!fx[i]) throw failure;
            }
            latency=std::max(latency,(fx[i]?fx[i]->processingLatency():0)+(synth[i]?synth[i]->processingLatency():0));
        }
        MixBus bus;
        bus.prepare(options.sampleRate);
        const bool limiter=!job->stems && snapshot->bus.limiter;
        const int compensation=latency+(limiter?MixBus::latency:0);
        const auto total=frames+compensation;
        bus.configure(snapshot->bus);
        std::array<MixFrame,blockSize> groups{};
        TruePeak detector;
        double energy=0;
        Loudness meter(options.sampleRate);
        for (int64_t offset = 0; offset < total; offset += blockSize) {
            if (stop.stop_requested() || job->cancel.load())
                throw juce::String("Export cancelled");
            const auto count = static_cast<int>(std::min<int64_t>(blockSize, total - offset));
            const auto skip=static_cast<int>(std::clamp<int64_t>(compensation-offset,0,count));
            if (!job->stems) std::fill_n(groups.begin(),count,MixFrame{});
            const auto beginBeat = timeline.beatAtSeconds(from + static_cast<double>(offset) / options.sampleRate);
            const auto endBeat = timeline.beatAtSeconds(from + static_cast<double>(offset + count) / options.sampleRate);
            for (int i=0;i<count;++i) beats[static_cast<std::size_t>(i)] =
                timeline.beatAtSeconds(from + static_cast<double>(offset+i) / options.sampleRate);
            for (std::size_t t = 0; t < snapshot->tracks.size(); ++t) {
                const auto &track = snapshot->tracks[t];
                if (!track.audible || (job->stems && stemForTrack[t] < 0))
                    continue;
                scratch.clear();
                const auto [first, last] =
                    noteWindow(track.notes, track.noteEndPrefix, beginBeat, endBeat);
                if (synth[t]) for (int at=0;at<count;at+=vst3::block) {
                    vst3::AudioBlock audio{};
                    vst3::MidiBlock midi{};
                    const auto length=std::min(count-at,vst3::block);
                    for (int j=0;j<vst3::block;++j) {
                        if (j<length && beats[at+j]<options.endBeat) {
                            const auto beat=beats[at+j];
                            gates[t]->automate(track.automation,beat);
                            for (auto i=first;i<last;++i) {
                                const auto& note=track.notes[i];
                                if (beat>=note.startBeat && beat<note.endBeat)
                                    gates[t]->add(note.channel,note.pitch,note.velocity,i+1);
                            }
                        } else gates[t]->automate(track.automation,-1.);
                        gates[t]->sample(midi,j);
                    }
                    const auto beat=beats[at];
                    juce::String failure;
                    if (!synth[t]->render(audio,beat,timeline.tempoAt(beat),
                          from+static_cast<double>(offset+at)/options.sampleRate,stop,failure,&midi)) throw failure;
                    const float left=static_cast<float>(track.volume*std::sqrt(1.0-track.pan));
                    const float right=static_cast<float>(track.volume*std::sqrt(1.0+track.pan));
                    for (int j=0;j<length;++j) {
                        scratch.setSample(0,at+j,audio[0][j]*left);
                        scratch.setSample(1,at+j,audio[1][j]*right);
                    }
                }
                else for (auto index = first; index < last; ++index) {
                    const auto &note = track.notes[index];
                    const auto noteStart =
                        static_cast<int64_t>(std::ceil((note.startSeconds - from) * options.sampleRate));
                    if(note.startBeat>=options.endBeat) continue;
                    const auto audibleEnd=note.endSeconds<=to+1e-9
                        ? note.endSeconds+note.releaseSeconds : to;
                    const auto noteEnd = static_cast<int64_t>(
                        std::ceil((audibleEnd - from) * options.sampleRate));
                    const auto begin = std::max(offset, noteStart),
                               end = std::min(offset + count, noteEnd);
                    const auto panL=std::sqrt((1.0 - note.pan) * 0.5);
                    const auto panR=std::sqrt((1.0 + note.pan) * 0.5);
                    for (auto frame = begin; frame < end; ++frame) {
                        const auto sample = static_cast<int>(frame - offset);
                        const auto beat = beats[static_cast<std::size_t>(sample)];
                        if (beat < note.startBeat || beat >= note.audibleEndBeat || frame>=frames)
                            continue;
                        const auto value = noteSample(track, note, beat, from + static_cast<double>(frame) / options.sampleRate, oscillator);
                        scratch.addSample(0,sample,static_cast<float>(value.left * panL));
                        scratch.addSample(1,sample,static_cast<float>(value.right * panR));
                    }
                }
                for (int sample = 0; sample < count; ++sample) {
                    auto left = scratch.getSample(0, sample), right = scratch.getSample(1, sample);
                    if (!track.gainPoints.empty() && (left != 0.0f || right != 0.0f)) {
                        const auto beat = beats[static_cast<std::size_t>(sample)];
                        const auto gain = static_cast<float>(gainAt(track.gainPoints, beat));
                        left *= gain;
                        right *= gain;
                    }
                    processors[t].processSample(left, right);
                    scratch.setSample(0,sample,left); scratch.setSample(1,sample,right);
                }
                if (fx[t]) for (int at=0;at<count;at+=vst3::block) {
                    vst3::AudioBlock packet{};
                    const auto length=std::min(count-at,vst3::block);
                    for (int ch=0;ch<2;++ch)
                        std::copy_n(scratch.getReadPointer(ch,at),length,packet[ch].data());
                    const auto beat=beats[static_cast<std::size_t>(at)];
                    juce::String failure;
                    if (!fx[t]->render(packet,beat,timeline.tempoAt(beat),
                        from+static_cast<double>(offset+at)/options.sampleRate,stop,failure)) throw failure;
                    for (int ch=0;ch<2;++ch)
                        std::copy_n(packet[ch].data(),length,scratch.getWritePointer(ch,at));
                }
                if (latency) for (int sample=0;sample<count;++sample) {
                    auto left=scratch.getSample(0,sample),right=scratch.getSample(1,sample);
                    alignment[t].tick(left,right,latency-(fx[t]?fx[t]->processingLatency():0)-(synth[t]?synth[t]->processingLatency():0));
                    scratch.setSample(0,sample,left); scratch.setSample(1,sample,right);
                }
                if (!job->stems) {
                    for(int i=0;i<count;++i)
                        groups[i].add(scratch.getSample(0,i),scratch.getSample(1,i),track.routing,snapshot->bus);
                } else if (skip<count && !files.writers[static_cast<std::size_t>(stemForTrack[t])]->writeFromAudioSampleBuffer(scratch,skip,count-skip)) {
                    throw juce::String("WAV write failed; check free disk space");
                }
            }
            if (!job->stems) {
                for(int i=0;i<count;++i) {
                    double l=0,r=0;
                    bus.sum(groups[i],snapshot->bus,l,r);
                    l*=snapshot->masterGain; r*=snapshot->masterGain;
                    bus.process(l,r,limiter);
                    if(i>=skip) {
                        job->peak=std::max({job->peak,std::abs(l),std::abs(r)});
                        energy+=l*l+r*r;
                        meter.push(l,r);
                        job->truePeak=std::max(job->truePeak,detector.push(l,r));
                    }
                    mix.setSample(0,i,static_cast<float>(l));
                    mix.setSample(1,i,static_cast<float>(r));
                }
                if (skip<count && !files.writers.front()->writeFromAudioSampleBuffer(mix, skip, count-skip))
                    throw juce::String("WAV write failed; check free disk space");
            }
            job->progress.store(static_cast<double>(offset + count) / static_cast<double>(total));
        }
        if(!job->stems) for(int i=0;i<TruePeak::taps;++i)
            job->truePeak=std::max(job->truePeak,detector.push(0,0));
        files.finishWriters();
        std::scoped_lock commitLock(job->commitMutex);
        if (job->cancel.load() || stop.stop_requested())
            throw juce::String("Export cancelled");
        files.publish();
        job->lufs=meter.integrated();
        if(!job->stems && frames>0) job->rms=std::sqrt(energy/(2.*frames));
        job->success.store(true);
        job->complete.store(true);
    } catch (const juce::String &failure) {
        job->failure = failure;
    } catch (const std::exception &failure) {
        job->failure = juce::String(failure.what());
    }
    job->complete.store(true);
}
} // namespace reidom::audio

namespace reidom::engine {
juce::var ReidomEngine::renderWav(const juce::var &request) {
    if ((!property(request, "expected_project_id").isVoid() &&
         stringProperty(request, "expected_project_id") != project_.id) ||
        (!property(request, "expected_revision").isVoid() &&
         static_cast<int64_t>(doubleProperty(request, "expected_revision", -1)) !=
             project_.revision))
        return error("render_project_changed", "Project changed while choosing export options. "
                                               "Open export again to use the current song");
    if (renderJob_ && !renderJob_->complete.load())
        return error("render_busy", "An export is already running");
    const auto mode = stringProperty(request, "export_mode", "mix");
    if (mode != "mix" && mode != "stems")
        return error("invalid_render_mode", "Unknown WAV export mode");
    const bool stems = mode == "stems";
    const auto snapshot = audioSnapshot_.load();
    if (!snapshot || !std::ranges::any_of(snapshot->tracks, [](const auto &track) {
            return track.audible && !track.notes.empty();
        }))
        return error("empty_project", "No audible notes to export");
    reidom::audio::RenderOptions options;
    options.sampleRate = doubleProperty(request, "sample_rate", 44100);
    options.bitDepth = intProperty(request, "bit_depth", 24);
    options.startBeat = doubleProperty(request, "start_beats", 0);
    options.endBeat = doubleProperty(request, "end_beats", snapshot->endBeat);
    options.tailSeconds = doubleProperty(request, "tail_seconds", 2);
    const auto path = stringProperty(request, stems ? "output_directory" : "output_path");
    if (!juce::File::isAbsolutePath(path) ||
        (stems ? !juce::File(path).isDirectory() : !path.endsWithIgnoreCase(".wav")))
        return error("invalid_output_path", stems ? "Choose an existing export folder" : "Choose an absolute .wav output path");
    if (!std::isfinite(options.sampleRate) || !std::isfinite(options.startBeat) ||
        !std::isfinite(options.endBeat) || !std::isfinite(options.tailSeconds) ||
        options.sampleRate < 22050 || options.sampleRate > 96000 ||
        (options.bitDepth != 16 && options.bitDepth != 24) || options.startBeat < 0 ||
        options.endBeat <= options.startBeat || options.endBeat > 100000 ||
        options.tailSeconds < 0 || options.tailSeconds > 30)
        return error("invalid_render_options", "Invalid export rate, bit depth, range or tail");
    if (boolProperty(request, "practice_preview") &&
        snapshot->timeline.secondsBetween(options.startBeat,options.endBeat) + options.tailSeconds > 32.0)
        return error("preview_range", "Preview must be at most 32 seconds");
    const auto bytes = std::ceil(
        (snapshot->timeline.secondsBetween(options.startBeat,options.endBeat) + options.tailSeconds) *
        options.sampleRate) * 2.0 * options.bitDepth / 8.0;
    if (bytes > 4294900000.0)
        return error("wav_size_limit",
                     "WAV would exceed the 4 GB RIFF limit; export a shorter range");
    if (stems) {
        for (std::size_t i = 0; i < snapshot->tracks.size(); ++i) {
            const auto& track = snapshot->tracks[i];
            if (!track.audible || !std::ranges::any_of(track.notes, [&](const auto& note) {
                    return note.startBeat < options.endBeat && note.audibleEndBeat > options.startBeat;
                })) continue;
            const auto* source = findTrack(track.id);
            auto name = source == nullptr ? juce::String{} : juce::File::createLegalFileName(source->name).trim().substring(0, 48);
            if (name.isEmpty()) name = "Track";
            const auto index = juce::String(static_cast<int>(i) + 101).substring(1);
            options.stems.push_back({i, index + " - " + name + ".wav"});
        }
        if (options.stems.empty())
            return error("empty_stem_range", "No audible tracks contain notes in this range");
        const auto free = juce::File(path).getBytesFreeOnVolume();
        if (free > 0 && (bytes + 4096.0) * static_cast<double>(options.stems.size()) > static_cast<double>(free))
            return error("insufficient_disk_space", "Not enough disk space for the selected stems");
    }
    auto job = std::make_shared<reidom::audio::RenderJob>();
    job->id = newId("render");
    job->stems = stems;
    job->fileCount = stems ? static_cast<int>(options.stems.size()) : 1;
    if (stems) {
        auto title = juce::File::createLegalFileName(project_.name).trim().substring(0, 48);
        if (title.isEmpty()) title = "Reidom";
        job->path = juce::File(path).getChildFile(title + " - Stems - " + job->id.substring(7)).getFullPathName();
    } else {
        job->path = path;
    }
    job->projectId = project_.id;
    job->revision = project_.revision;
    renderWorker_ = std::jthread(reidom::audio::renderToFile, job, snapshot, std::move(options),
                                 &ReidomEngine::oscillator);
    renderJob_ = std::move(job);
    return renderStatus(request);
}
juce::var ReidomEngine::renderStatus(const juce::var &request) const {
    if (!renderJob_ || (!stringProperty(request, "job_id").isEmpty() &&
                        stringProperty(request, "job_id") != renderJob_->id))
        return error("unknown_render", "Export job no longer exists");
    const auto done = renderJob_->complete.load();
    return ok(object(
        {{"job_id", renderJob_->id},
         {"project_id", renderJob_->projectId},
         {"revision", renderJob_->revision},
         {"complete", done},
         {"progress", renderJob_->progress.load()},
         {"success", done && renderJob_->success.load()},
         {"cancelled", done && renderJob_->cancel.load() && !renderJob_->success.load()},
         {"error", done ? renderJob_->failure : juce::String{}},
         {"integrated_lufs",done && renderJob_->success.load() && renderJob_->lufs>-160 ? juce::var(renderJob_->lufs) : juce::var{}},
         {"true_peak_dbtp",done && renderJob_->success.load() && !renderJob_->stems ? juce::var(20*std::log10(std::max(1.e-8,renderJob_->truePeak))) : juce::var{}},
         {"peak_dbfs",done && renderJob_->success.load() && !renderJob_->stems ? juce::var(20*std::log10(std::max(1.e-8,renderJob_->peak))) : juce::var{}},
         {"rms_dbfs",done && renderJob_->success.load() && !renderJob_->stems ? juce::var(20*std::log10(std::max(1.e-8,renderJob_->rms))) : juce::var{}},
         {"file_count", renderJob_->fileCount},
         {"file_path", done && renderJob_->success.load() && !renderJob_->stems ? renderJob_->path : juce::String{}},
         {"directory_path", done && renderJob_->success.load() && renderJob_->stems ? renderJob_->path : juce::String{}}}));
}
} // namespace reidom::engine
