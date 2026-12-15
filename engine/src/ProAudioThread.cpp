#include "ProAudioThread.h"

#if defined(_WIN32)
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>

namespace fh
{
void joinProAudio()
{
    using Set = HANDLE (WINAPI*) (LPCWSTR, LPDWORD);
    static const Set set = [] {
        HMODULE avrt = LoadLibraryW (L"avrt.dll");
        return avrt != nullptr ? reinterpret_cast<Set> (reinterpret_cast<void*> (GetProcAddress (avrt, "AvSetMmThreadCharacteristicsW"))) : nullptr;
    }();
    if (set != nullptr)
    {
        DWORD task = 0;
        set (L"Pro Audio", &task);
    }
}
} // namespace fh
#else
namespace fh
{
void joinProAudio() {}
} // namespace fh
#endif
