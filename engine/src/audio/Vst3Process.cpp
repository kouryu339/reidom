#include "Vst3Process.h"
#ifdef _WIN32
 #define NOMINMAX
 #include <windows.h>
 #include <cwchar>
#endif

namespace reidom::audio {

struct Vst3Process::Native {
#ifdef _WIN32
    HANDLE process=nullptr, job=nullptr;
    ~Native() {
        if (job) CloseHandle(job);
        if (process) CloseHandle(process);
    }
#else
    juce::ChildProcess process;
#endif
};

Vst3Process::Vst3Process() : native_(std::make_unique<Native>()) {}
Vst3Process::~Vst3Process() { if (running()) { kill(); wait(200); } }

bool Vst3Process::start(const juce::File& folder) {
    const auto exe=juce::File::getSpecialLocation(juce::File::currentExecutableFile).getFullPathName();
#ifdef _WIN32
    auto arguments=juce::String("\"") + exe + "\" --vst3-live \"" + folder.getFullPathName() + "\"";
    auto command=std::wstring(arguments.toWideCharPointer());
    std::vector<wchar_t> environment;
    if (const auto start=GetEnvironmentStringsW()) {
        for (auto cursor=start;*cursor;) {
            const auto length=std::wcslen(cursor);
            const auto key=juce::String(cursor).upToFirstOccurrenceOf("=",false,false).toUpperCase();
            if (!key.startsWith("REIDOM_") && !key.contains("TOKEN") && !key.contains("API_KEY") && !key.contains("SECRET"))
                environment.insert(environment.end(),cursor,cursor+length+1);
            cursor+=length+1;
        }
        FreeEnvironmentStringsW(start);
    }
    if (environment.empty()) environment.push_back(0);
    environment.push_back(0);
    STARTUPINFOW info{};
    info.cb=sizeof(info);
    PROCESS_INFORMATION child{};
    // Never let a hosted plug-in inherit the engine's listening/client sockets.
    if (!CreateProcessW(exe.toWideCharPointer(),command.data(),nullptr,nullptr,FALSE,
            CREATE_NO_WINDOW|CREATE_SUSPENDED|CREATE_UNICODE_ENVIRONMENT,environment.data(),
            folder.getFullPathName().toWideCharPointer(),&info,&child)) return false;
    native_->process=child.hProcess;
    native_->job=CreateJobObjectW(nullptr,nullptr);
    if (native_->job) {
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits{};
        limits.BasicLimitInformation.LimitFlags=JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        if (!SetInformationJobObject(native_->job,JobObjectExtendedLimitInformation,&limits,sizeof(limits)) ||
            !AssignProcessToJobObject(native_->job,child.hProcess)) {
            CloseHandle(native_->job);
            native_->job=nullptr;
        }
    }
    const auto resumed=ResumeThread(child.hThread)!=static_cast<DWORD>(-1);
    CloseHandle(child.hThread);
    if (!resumed) { (void)kill(); return false; }
    return true;
#else
    return native_->process.start(juce::StringArray{exe,"--vst3-live",folder.getFullPathName()},0);
#endif
}

bool Vst3Process::running() const {
#ifdef _WIN32
    return native_->process && WaitForSingleObject(native_->process,0)==WAIT_TIMEOUT;
#else
    return native_->process.isRunning();
#endif
}
bool Vst3Process::wait(int milliseconds) const {
#ifdef _WIN32
    return !native_->process || WaitForSingleObject(native_->process,static_cast<DWORD>(milliseconds))==WAIT_OBJECT_0;
#else
    return native_->process.waitForProcessToFinish(milliseconds);
#endif
}
bool Vst3Process::kill() {
#ifdef _WIN32
    return native_->process && TerminateProcess(native_->process,3)!=FALSE;
#else
    return native_->process.kill();
#endif
}
}
