// Four Hands Engine: the «Curves» effect (FX3, 24/12/2026).
#pragma once

#include "Effects.h"

namespace fh
{
/** Time, bits, a distortion, a filter, noise, volume, width and pan, moved by curves that follow the song or start with its notes. */
std::unique_ptr<OwnEffect> makeCurves();

/** Code 0 if it is well (codes 120 to 129 and 140 to 146). */
int curvesSelfTest();
} // namespace fh
