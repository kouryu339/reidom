#include "AudioReview.h"
#include "Loudness.h"
#include "TruePeak.h"
#include "../protocol/JsonUtils.h"
#include <juce_audio_formats/juce_audio_formats.h>
#include <juce_dsp/juce_dsp.h>
#include <numeric>
#include <map>
#include <bit>

namespace reidom::audio {
namespace {
using namespace engine;
using juce::String;
constexpr double step=.05;
constexpr int cutoffs[]={60,150,400,1000,2500,6000,12000};
using Bands=std::array<double,8>;
double db(double e) {return 10*std::log10(std::max(1e-16,e));}
struct Slice {
    Bands power{};
    double level=-160,pitch=-1,clarity=0;
};
struct Analysis {
    juce::var report;
    std::vector<Slice> slices;
    double gate=-70;
};

// Isolated pitched stems only. Average down to roughly 8 kHz, then find the
// earliest well-matching period. Aperiodic frames must not become wrong notes.
void estimatePitch(const float* channel,int count,double rate,Slice& frame) {
    const int stride=std::max(1,int(rate/8000));
    if(count<rate*.045) return;
    std::array<double,810> x{};
    const int n=count/stride;
    const double mean=std::accumulate(channel,channel+count,0.)/count;
    for(int i=0;i<n;++i)
        for(int j=0;j<stride;++j) x[i]+=channel[i*stride+j]-mean;
    const double hz=rate/stride;
    const int first=std::max(2,int(hz/1500)),last=std::min(n/2-1,int(hz/50));
    std::array<double,410> ac{};
    double best=0;
    for(int lag=first-1;lag<=last+1;++lag) {
        double sum=0,energy=0;
        for(int j=0;j<n-lag;++j) {
            const auto a=x[j],b=x[j+lag];
            sum+=a*b;
            energy+=a*a+b*b;
        }
        ac[lag]=2*sum/(energy+1e-14);
        if(lag>=first && lag<=last) best=std::max(best,ac[lag]);
    }
    for(int i=first;i<=last;++i) {
        const auto a=ac[i-1],b=ac[i],c=ac[i+1];
        if(b<std::max(.84,best*.96) || b<=a || b<c) continue;
        const double period=i+.5*(a-c)/(a-2*b+c);
        frame.pitch=69+12*std::log2(hz/(440*period));
        frame.clarity=b;
        return;
    }
}

Analysis analyse(const String& path,bool pitched) {
    if(!juce::File::isAbsolutePath(path) || path.replaceCharacter('\\','/').startsWith("//"))
        throw String("Expected a local audio path");
    const juce::File file(path);
    if(!file.hasFileExtension("wav;flac;mp3;aiff;aif") || file.isSymbolicLink() || !file.existsAsFile() ||
       file.getSize()>1024ll*1024*1024) throw String("Expected a local audio file up to 1 GiB");
    juce::AudioFormatManager formats;
    formats.registerBasicFormats();
    std::unique_ptr<juce::AudioFormatReader> reader(formats.createReaderFor(file));
    if(!reader) throw String("Cannot decode this audio format; try PCM WAV or FLAC");
    const auto rate=reader->sampleRate;
    const auto length=reader->lengthInSamples;
    const int channels=static_cast<int>(reader->numChannels);
    if(!(rate>=8000 && rate<=96000) || channels<1 || channels>2 || length<=0 || length>rate*600)
        throw String("Expected mono/stereo, 8–96 kHz, up to 10 minutes per file");
    Analysis result;
    Loudness loudness(rate);
    TruePeak peak;
    double maxPeak=0,power=0,mid=0,side=0,highest=-160;
    int fullScale=0;
    const int block=int(std::ceil(rate*step));
    const int size=int(std::bit_ceil(unsigned(block)));
    juce::dsp::FFT fft(std::countr_zero(unsigned(size)));
    std::vector<float> spectrum(2*size);
    std::vector<float> window(block);
    juce::dsp::WindowingFunction<float>::fillWindowingTables(window.data(),window.size(),
        juce::dsp::WindowingFunction<float>::hann,false);
    juce::AudioBuffer<float> pcm(channels,block);
    Bands bands{};
    for(int i=0;;++i) {
        const auto at=std::llround(i*rate*step);
        if(at>=length) break;
        const int count=int(std::min<juce::int64>(length,std::llround((i+1)*rate*step))-at);
        if(!reader->read(&pcm,0,count,at,true,true)) throw String("Audio decode failed at frame ")+String(i);
        const auto* left=pcm.getReadPointer(0);
        const auto* right=pcm.getReadPointer(channels-1);
        Slice frame;
        double le=0,re=0;
        for(int j=0;j<count;++j) {
            const double l=left[j],r=right[j];
            if(!(std::abs(l)<=64 && std::abs(r)<=64)) throw String("Invalid PCM amplitude");
            loudness.push(l,channels==1?0.:r);
            maxPeak=std::max(maxPeak,peak.push(l,r));
            if(std::max(std::abs(l),std::abs(r))>=.99996) ++fullScale;
            le+=l*l;re+=r*r;
            mid+=(l+r)*(l+r);side+=(l-r)*(l-r);
        }
        frame.level=db((le+re)/2/count);
        highest=std::max(highest,frame.level);
        power+=(le+re)/2;
        if(pitched && frame.level>-80) estimatePitch(le>=re?left:right,count,rate,frame);
        for(int ch=0;ch<channels;++ch) {
            std::fill(spectrum.begin(),spectrum.end(),0.f);
            for(int j=0;j<count;++j) spectrum[j]=pcm.getReadPointer(ch)[j]*window[j];
            fft.performFrequencyOnlyForwardTransform(spectrum.data(),true);
            for(int k=1;k<=size/2;++k) {
                const auto b=std::upper_bound(std::begin(cutoffs),std::end(cutoffs),k*rate/size)-std::begin(cutoffs);
                frame.power[b]+=double(spectrum[k])*spectrum[k]/(double(size)*block*channels);
            }
        }
        for(size_t k=0;k<bands.size();++k) bands[k]+=frame.power[k];
        result.slices.push_back(frame);
    }
    for(int i=0;i<TruePeak::taps;++i) maxPeak=std::max(maxPeak,peak.push(0,0));
    result.gate=std::max(-70.,highest-42.);
    std::vector<double> levels;
    int voiced=0;
    for(const auto& f:result.slices) if(f.level>=result.gate) {
        levels.push_back(f.level);
        if(f.pitch>=0) ++voiced;
    }
    std::sort(levels.begin(),levels.end());
    const auto span=levels.empty()?0:levels[(levels.size()-1)*9/10]-levels[(levels.size()-1)/10];
    const auto sum=std::accumulate(bands.begin(),bands.end(),0.);
    std::vector<juce::var> distribution,alerts;
    for(double band:bands) distribution.emplace_back(sum>0?band/sum:0.);
    if(levels.empty()) alerts.emplace_back("below_activity_gate");
    if(maxPeak>1) alerts.emplace_back("true_peak_over_zero");
    if(fullScale>0) alerts.emplace_back("full_scale_samples");
    if(sum>0 && (bands[0]+bands[1])/sum>.65) alerts.emplace_back("bass_dominant");
    if(side>4*mid && side>1e-8) alerts.emplace_back("mono_fold_down_risk");
    const double integrated=loudness.integrated();
    result.report=object({{"seconds",length/rate},{"sample_rate",rate},{"channels",channels},
        {"rms_dbfs",db(power/length)},{"true_peak_dbtp",db(maxPeak*maxPeak)},{"full_scale_frames",fullScale},
        {"integrated_lufs",integrated>-160?juce::var(integrated):juce::var{}},
        {"active_windows",int(levels.size())},{"gate_dbfs",result.gate},{"active_p90_p10_db",span},
        {"band_energy_share",array(distribution)},{"listen",array(alerts)}});
    if(pitched) result.report.getDynamicObject()->setProperty("periodic_windows",voiced);
    return result;
}

struct Finding {
    int windows=0;
    std::vector<juce::var> examples;
    void add(int first,int end,juce::var detail) {
        windows+=end-first;
        if(examples.size()<8) examples.push_back(object({{"start_seconds",first*step},{"end_seconds",end*step},
            {"evidence",detail}}));
    }
};
juce::var compare(const Analysis& lead,const Analysis& other,bool backing) {
    std::map<String,Finding> issues;
    const Slice silence;
    const int n=int(std::max(lead.slices.size(),other.slices.size()));
    String current;
    juce::var evidence;
    int first=0,unknown=0,eligible=0,active=0,uncertainStart=-1;
    std::vector<juce::var> uncertain;
    for(int i=0;i<=n;++i) {
        const auto& a=i<int(lead.slices.size())?lead.slices[i]:silence;
        const auto& b=i<int(other.slices.size())?other.slices[i]:silence;
        bool aOn=a.level>=lead.gate,bOn=b.level>=other.gate;
        if(aOn || bOn) ++active;
        const bool unpitched=!backing && aOn && bOn && (a.pitch<0 || b.pitch<0);
        if(unpitched && uncertainStart<0) uncertainStart=i;
        if(!unpitched && uncertainStart>=0) {
            if(uncertain.size()<8)
                uncertain.push_back(object({{"start_seconds",uncertainStart*step},{"end_seconds",i*step}}));
            uncertainStart=-1;
        }
        String code;
        juce::var detail;
        if(backing) {
            if(aOn && bOn) {
                ++eligible;
                double shared=0,total=0;
                for(size_t k=0;k<a.power.size();++k) {
                    total+=a.power[k];
                    if(b.power[k]>a.power[k]*2) shared+=a.power[k];
                }
                if(total>0 && shared/total>.6) {
                    code="possible_masking";
                    detail=object({{"lead_power_in_dominated_bands",shared/total},{"backing_minus_lead_db",b.level-a.level}});
                }
            }
        } else if(aOn!=bOn) {
            code=aOn?"extra_activity":"missing_activity";
            detail=object({{"render_dbfs",a.level},{"reference_dbfs",b.level}});
        } else if(aOn) {
            if(unpitched) ++unknown;
            else {
                ++eligible;
                const double difference=a.pitch-b.pitch;
                if(std::abs(difference)>.75) {
                    code=std::abs(std::abs(difference)-12)<.75?"octave_difference":"pitch_difference";
                    detail=object({{"render_midi",a.pitch},{"reference_midi",b.pitch},{"cents",100*difference},
                        {"periodicity",std::min(a.clarity,b.clarity)}});
                }
            }
        }
        if(code!=current) {
            if(current.isNotEmpty() && i-first>=(backing?4:2)) issues[current].add(first,i,evidence);
            first=i;current=code;evidence=detail;
        }
    }
    if(!backing) {
        auto attacks=[](const Analysis& x) {
            std::vector<int> starts;
            double last=-160;
            for(size_t i=0;i<x.slices.size();++i) {
                const double level=x.slices[i].level;
                if(level>=x.gate && (last<x.gate || level-last>=9.) &&
                   (starts.empty() || int(i)-starts.back()>=3)) starts.push_back(int(i));
                last=level;
            }
            return starts;
        };
        const auto a=attacks(lead),b=attacks(other);
        size_t j=0;
        for(int reference:b) {
            while(j<a.size() && a[j]<reference-5) ++j;
            if(j==a.size() || a[j]>reference+5) continue;
            if(j+1<a.size() && std::abs(a[j+1]-reference)<std::abs(a[j]-reference)) ++j;
            const int delta=a[j++]-reference;
            if(std::abs(delta)>=2)
                issues["onset_offset"].add(reference,reference+1,object({{"render_minus_reference_ms",delta*50}}));
        }
    }
    juce::var summary(new juce::DynamicObject);
    for(const auto& [name,f]:issues) summary.getDynamicObject()->setProperty(name,object({
        {"windows",f.windows},{"examples",array(f.examples)}}));
    // Coverage is evidence availability, never a quality score. Even identical
    // recordings may have no comparable pitch (unison sections, breath, noise).
    auto result=object({{"window_ms",50},{"comparable_windows",eligible},{"active_union_windows",active},
        {"unpitched_overlap_windows",unknown},{"listen",summary}});
    if(!backing) {
        const double coverage=active?double(eligible)/active:0.;
        result.getDynamicObject()->setProperty("pitch_coverage",coverage);
        result.getDynamicObject()->setProperty("pitch_evidence",eligible==0?"none":
            (eligible<4 || coverage<.6)?"limited":"available");
        result.getDynamicObject()->setProperty("unpitched_examples",array(uncertain));
    }
    return result;
}
}
juce::var reviewAudio(const juce::var& request) {
    using namespace engine;
    const auto path=stringProperty(request,"path");
    const auto reference=stringProperty(request,"reference");
    const auto backing=stringProperty(request,"backing");
    if(reference.isNotEmpty() && backing.isNotEmpty()) throw juce::String("Choose reference or backing, not both");
    const auto input=analyse(path,reference.isNotEmpty());
    std::vector<juce::var> bands;
    for(auto edge:cutoffs) bands.emplace_back(edge);
    auto report=object({{"schema","reidom-audio-review/v1"},{"input",input.report},{"band_edges_hz",array(bands)},
        {"mode",reference.isNotEmpty()?"solo_reference":backing.isNotEmpty()?"lead_backing":"mix"}});
    if(reference.isNotEmpty() || backing.isNotEmpty()) {
        const auto other=analyse(reference.isNotEmpty()?reference:backing,reference.isNotEmpty());
        report.getDynamicObject()->setProperty("other",other.report);
        report.getDynamicObject()->setProperty("comparison",compare(input,other,backing.isNotEmpty()));
    }
    return report;
}
} // namespace reidom::audio
