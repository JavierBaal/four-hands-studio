# Where the «Curves» effect comes from

Parts of the engine's «Curves» effect are modified versions of code by tiagolr (Tilr). The originals are not stored here, only their licences.

| In the engine | From | Licence |
|---|---|---|
| `src/Curve.h` | `Pattern.cpp` of [GATE-12](https://github.com/tiagolr/gate12) 1.3.3 (its curve is based on [SimpleSide](https://github.com/KottV/SimpleSide)) | GPL-3.0 (`LICENSE-GPL-3.0`) |
| `src/Curves.cpp`, reading the sound back in time | `Delay.cpp` and `PluginProcessor.cpp` of [TIME-12](https://github.com/tiagolr/time12) 1.2.3 | GPL-3.0 (`LICENSE-GPL-3.0`) |
| `src/Ms20Filter.h` | `MS20.cpp` of [FILT-R](https://github.com/tiagolr/filtr), based on the [Yutani](https://github.com/JoepVanlier/JSFX) filters of Joep Vanlier (Saike) | AGPL-3.0 (`LICENSE-AGPL-3.0`); Yutani, MIT (`LICENSE-Yutani-MIT`) |

What changed is written at the top of each file. Those files keep these licences; the engine as a whole is AGPL-3.0, which allows combining them (GPL-3.0, section 13). Nothing of this may be used in `packages/`, which is MIT.
