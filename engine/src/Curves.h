// Four Hands Engine: the «Curves» effect (FX3, 24/12/2026).
#pragma once

#include "Effects.h"

namespace fh
{
/** Time, a filter and the volume, moved by curves that follow the song or start with its notes. */
std::unique_ptr<OwnEffect> makeCurves();

/** Code 0 if it is well (codes 120 to 129). */
int curvesSelfTest();
} // namespace fh
