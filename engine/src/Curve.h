// Four Hands Engine: a drawn curve (FX3, 24/12/2026).
//
// Points joined by shapes, read at any place from 0 to 1. The shapes and how they bend come from
// Pattern.cpp, Copyright (C) tiagolr (Tilr), in GATE-12 1.3.3 (https://github.com/tiagolr/gate12),
// GPL-3.0; its `curve` is based on SSCurve.cpp of SimpleSide (https://github.com/KottV/SimpleSide).
// This file is a modified version of 24/12/2026, still under GPL-3.0 (engine/third_party/tiagolr):
// what changed is that a curve is never edited once made (no locks on the audio thread), that it
// is searched by where each stretch starts, and that repeats are counted instead of worked out
// from the tension.
#pragma once

#include <algorithm>
#include <cmath>
#include <vector>

namespace fh
{
/** In the order of CURVE_SHAPES (packages/core/src/curves.ts). */
enum class CurveShape { line, curve, s, sine, hold, pulse, wave, stairs };

struct CurvePoint
{
    double x = 0, y = 0;
    CurveShape shape = CurveShape::line;
    /** The bend (-100 to 100), or how many times (pulse, wave, stairs). */
    double amount = 0;
};

class Curve
{
public:
    Curve() = default;
    /** The points in order, 0 to 1. After the last one comes the first again. */
    explicit Curve (std::vector<CurvePoint> points)
    {
        if (points.empty())
            return;
        const auto first = points.front(), last = points.back();
        // The way across the seam, on both sides, so a curve repeats (and starts) as it was drawn.
        CurvePoint before = last, after = first;
        before.x -= 1;
        after.x += 1;
        points.insert (points.begin(), before);
        points.push_back (after);
        for (size_t i = 0; i + 1 < points.size(); ++i)
            segments.push_back (Segment::between (points[i], points[i + 1]));
    }

    bool empty() const { return segments.empty(); }

    /** The height at `x` (0 to 1). */
    double at (double x) const
    {
        // The last stretch that starts at or before x: at a jump, what comes after it. A hair before it
        // (how the place was added up) is there too, so a jump falls on the same sample every time.
        auto it = std::upper_bound (segments.begin(), segments.end(), x + 1e-9, [] (double v, const Segment& s) { return v < s.x1; });
        if (it == segments.begin())
            return segments.front().y1;
        return (--it)->at (x);
    }
    /** Where it ends: the height just before 1. */
    double end() const { return at (1.0 - 1e-8); }

private:
    struct Segment
    {
        double x1 = 0, x2 = 0, y1 = 0, y2 = 0, power = 1, amount = 0;
        CurveShape shape = CurveShape::line;

        static Segment between (const CurvePoint& a, const CurvePoint& b)
        {
            Segment s;
            s.x1 = a.x;
            s.x2 = b.x;
            s.y1 = a.y;
            s.y2 = b.y;
            s.shape = a.shape;
            s.amount = a.amount;
            s.power = std::pow (1.1, std::abs (a.amount) / 2.0);
            return s;
        }

        /** 0 to 1 bent: slow first (positive) or fast first (negative). */
        double bend (double t) const { return amount >= 0 ? std::pow (t, power) : 1.0 - std::pow (1.0 - t, power); }

        double at (double x) const
        {
            if (shape == CurveShape::hold)
                return y1;
            if (x2 <= x1)
                return y2;
            const double t = std::clamp ((x - x1) / (x2 - x1), 0.0, 1.0);
            const double n = std::max (1.0, amount);
            double y = t;
            switch (shape)
            {
                case CurveShape::curve:
                    y = bend (t);
                    break;
                case CurveShape::s:
                    y = t < 0.5 ? bend (2 * t) / 2 : 1.0 - bend (2 * (1.0 - t)) / 2;
                    break;
                case CurveShape::sine:
                    y = 0.5 - 0.5 * std::cos (kPi * t);
                    break;
                case CurveShape::pulse:
                    y = std::fmod (t * n, 1.0) < 0.5 ? 0.0 : 1.0;
                    break;
                case CurveShape::wave:
                    y = 0.5 - 0.5 * std::cos (kPi * t * (2 * n - 1));
                    break;
                case CurveShape::stairs:
                    y = n < 2 ? 0.0 : std::min (std::floor (t * n), n - 1) / (n - 1);
                    break;
                case CurveShape::line:
                case CurveShape::hold:
                    break;
            }
            return y1 + y * (y2 - y1);
        }
    };
    static constexpr double kPi = 3.14159265358979323846;
    std::vector<Segment> segments;
};

} // namespace fh
