// Alone in its file, away from JUCE: windows.h brings names and macros that clash with it.
#include "LetForward.h"

#if defined(_WIN32)
#ifndef NOMINMAX
#define NOMINMAX
#endif
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>

namespace fh
{
void letTheAppForward()
{
    AllowSetForegroundWindow (ASFW_ANY);
}
} // namespace fh
#else
namespace fh
{
void letTheAppForward() {}
} // namespace fh
#endif
