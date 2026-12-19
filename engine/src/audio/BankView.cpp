#include "LocalSources.h"
#include <juce_cryptography/juce_cryptography.h>

#if JUCE_WINDOWS
 #ifndef NOMINMAX
  #define NOMINMAX
 #endif
 #include <windows.h>
 #include <bcrypt.h>
#endif

namespace reidom::audio {
namespace {
#if JUCE_WINDOWS
// Verify with sequential reads, not by touching every page in the playback
// view. Deny writes and renames until JUCE holds the same immutable file.
struct BankReader {
    HANDLE input=INVALID_HANDLE_VALUE;
    BCRYPT_ALG_HANDLE provider=nullptr;
    BCRYPT_HASH_HANDLE hash=nullptr;

    ~BankReader() {
        if(hash) BCryptDestroyHash(hash);
        if(provider) BCryptCloseAlgorithmProvider(provider,0);
        if(input!=INVALID_HANDLE_VALUE) CloseHandle(input);
    }

    juce::String digest(const juce::File& file,size_t size) {
        input=CreateFileW(file.getFullPathName().toWideCharPointer(),GENERIC_READ,FILE_SHARE_READ,
                          nullptr,OPEN_EXISTING,FILE_FLAG_SEQUENTIAL_SCAN|FILE_FLAG_OPEN_REPARSE_POINT,nullptr);
        BY_HANDLE_FILE_INFORMATION info{};
        if(input==INVALID_HANDLE_VALUE || !GetFileInformationByHandle(input,&info) ||
           (info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) || info.nFileSizeHigh ||
           info.nFileSizeLow!=size) return {};
        if(BCryptOpenAlgorithmProvider(&provider,BCRYPT_SHA256_ALGORITHM,nullptr,0)<0 ||
           BCryptCreateHash(provider,&hash,nullptr,0,nullptr,0,0)<0) return {};
        std::vector<unsigned char> buffer(1024*1024);
        while(size) {
            DWORD read=0;
            const auto count=static_cast<DWORD>(std::min(buffer.size(),size));
            if(!ReadFile(input,buffer.data(),count,&read,nullptr) || read==0 ||
               BCryptHashData(hash,buffer.data(),read,0)<0) return {};
            size-=read;
        }
        unsigned char bytes[32]{};
        if(BCryptFinishHash(hash,bytes,sizeof(bytes),0)<0) return {};
        return "local."+juce::String::toHexString(bytes,sizeof(bytes),0).toLowerCase();
    }
};
#endif
}

BankView openBank(const juce::File& file,size_t length) {
    BankView result;
#if JUCE_WINDOWS
    BankReader reader;
    if(length>1024*1024) {
        result.id=reader.digest(file,length);
        if(result.id.isEmpty()) return {};
    }
#endif
    result.mapping=std::make_unique<juce::MemoryMappedFile>(file,juce::MemoryMappedFile::readOnly);
    if(!result.mapping->getData() || result.mapping->getSize()!=length) return {};
    result.bytes={static_cast<const unsigned char*>(result.mapping->getData()),length};
    if(result.id.isEmpty()) result.id="local."+juce::SHA256(result.bytes.data(),length).toHexString();
    return result;
}
}
