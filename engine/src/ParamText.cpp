#include "ParamText.h"

#include <cmath>
#include <functional>
#include <iostream>
#include <vector>

namespace fh
{
namespace
{
constexpr int kTextLength = 128;

juce::String fold (const juce::String& s)
{
    return s.trim().toLowerCase().replace (juce::String::fromUTF8 ("\xe2\x88\x92"), "-").replaceCharacter (',', '.').removeCharacters (" ");
}

/** A number as a text says it: in its base unit (Hz, ms), with that unit and how finely it was written. */
struct Number
{
    double value = 0;
    double step = 1;       // one unit of its last decimal, in the base unit
    juce::String unit;     // "hz", "ms", "db", "%"… or empty
};

/** `unit`: the one to take when the text has none. */
std::optional<Number> readNumber (const juce::String& text, const juce::String& unit = {})
{
    const auto s = fold (text);
    int i = 0;
    const bool negative = s.startsWithChar ('-');
    if (negative || s.startsWithChar ('+'))
        ++i;
    if (s.substring (i).startsWith ("inf") || s.substring (i).startsWith (juce::String::fromUTF8 ("\xe2\x88\x9e")))
        return Number { negative ? -1.0e9 : 1.0e9, 1.0, {} };
    const int first = i;
    int decimals = 0;
    bool point = false;
    for (; i < s.length(); ++i)
    {
        const auto c = s[i];
        if (c == '.' && ! point)
            point = true;
        else if (juce::CharacterFunctions::isDigit (c))
            decimals += point ? 1 : 0;
        else
            break;
    }
    if (i == first || (point && i == first + 1))
        return {};
    // "1/8" is the name of a note value, not a one.
    if (s[i] == '/')
        return {};
    Number n;
    n.value = s.substring (first, i).getDoubleValue() * (negative ? -1.0 : 1.0);
    n.step = std::pow (10.0, -decimals);
    n.unit = s.substring (i);
    if (n.unit.isEmpty())
        n.unit = fold (unit);
    double scale = 1;
    if (n.unit == "khz" || n.unit == "k")
        scale = 1000, n.unit = "hz";
    else if (n.unit == "s" || n.unit == "sec")
        scale = 1000, n.unit = "ms";
    n.value *= scale;
    n.step *= scale;
    return n;
}

class Reader
{
public:
    Reader (const juce::AudioProcessorParameter& p, const juce::String& wanted) : param (p), original (wanted.trim()), text (fold (wanted)), label (p.getLabel())
    {
        // "3" where the plugin shows "1.20 kHz" is three of those.
        const auto now = show (param.getValue());
        juce::String unit;
        if (const auto n = readNumber (now, label); n.has_value() && n->unit.isNotEmpty())
            unit = fold (now).endsWith ("khz") ? "khz" : n->unit == "ms" && ! fold (now).endsWith ("ms") ? "s" : n->unit;
        number = readNumber (text, unit);
    }

    std::optional<float> find()
    {
        const auto answer = param.getValueForText (original);
        const bool inside = std::isfinite (answer) && answer >= 0.0f && answer <= 1.0f;
        sample();
        if (! tells)
        {
            // It shows the same whatever the value: nothing to check against. Its answer, unless
            // it is the zero of one that cannot read; then a plain number is the value itself.
            if (inside && answer > 0.0f)
                return answer;
            if (number.has_value() && number->value >= 0 && number->value <= 1 && text.containsOnly ("0123456789."))
                return (float) number->value;
            return {};
        }
        if (inside && agrees (show (answer)))
            return answer;
        const auto found = search();
        if (found.has_value() && agrees (show (*found)))
            return found;
        // A plugin that does read its own texts may know better than this file what was meant.
        if (inside && readsItsOwn())
            return answer;
        return found;
    }

private:
    juce::String show (float v) const { return param.getText (v, kTextLength); }

    /** Whether a shown text is what was asked for, as finely as it is shown. */
    bool agrees (const juce::String& shown) const
    {
        if (fold (shown) == text || fold (shown + label) == text)
            return true;
        const auto t = target (shown);
        const auto n = readNumber (shown, label);
        return t.has_value() && n.has_value() && std::abs (n->value - *t) <= n->step * 0.5 + 1.0e-9;
    }

    /** The wanted number in the unit of a shown text; none if they are different things. */
    std::optional<double> target (const juce::String& shown) const
    {
        if (! number.has_value())
            return {};
        const auto n = readNumber (shown, label);
        if (! n.has_value())
            return {};
        if (number->unit == n->unit || number->unit.isEmpty() || std::abs (n->value) >= 1.0e9 || std::abs (number->value) >= 1.0e9)
            return number->value;
        // "50 %" of one that goes from 0 to 1.
        if (number->unit == "%" && n->unit.isEmpty() && zeroToOne)
            return number->value / 100.0;
        // It shows no unit: nothing says they differ.
        return n->unit.isEmpty() && number->unit != "%" ? std::optional<double> (number->value) : std::nullopt;
    }

    /** What it shows along its range. */
    void sample()
    {
        const int steps = param.getNumSteps();
        const int count = steps >= 2 && steps <= 4096 ? steps : 1025;
        for (int i = 0; i < count; ++i)
        {
            const auto v = (float) i / (float) (count - 1);
            values.push_back (v);
            shown.push_back (show (v));
            tells = tells || fold (shown.back()) != fold (shown.front());
        }
        const auto a = readNumber (shown.front(), label), b = readNumber (shown.back(), label);
        zeroToOne = a.has_value() && b.has_value() && a->unit.isEmpty() && std::abs (a->value) < 1.0e-9 && std::abs (b->value - 1.0) < 1.0e-9;
    }

    std::optional<float> search() const
    {
        // By name: "On", "Saw", "1/8". The middle of where it reads so; an end if it reaches it.
        const auto last = shown.size() - 1;
        for (size_t i = 0; i <= last; ++i)
        {
            if (fold (shown[i]) != text)
                continue;
            size_t j = i;
            while (j < last && fold (shown[j + 1]) == text)
                ++j;
            return within (i == 0 ? 0.0f : values[i], j == last ? 1.0f : values[j]);
        }
        // A switch that shows 0 and 1.
        if (zeroToOne)
        {
            if (text == "on" || text == "true" || text == "yes")
                return 1.0f;
            if (text == "off" || text == "false" || text == "no")
                return 0.0f;
        }
        // By number: the two samples it falls between, and then as close as the text tells.
        std::vector<std::pair<float, double>> points;
        double wanted = 0;
        for (size_t i = 0; i <= last; ++i)
            if (const auto t = target (shown[i]); t.has_value())
            {
                points.push_back ({ values[i], readNumber (shown[i], label)->value });
                wanted = *t;
            }
        if (points.empty())
            return {};
        for (size_t i = 0; i < points.size(); ++i)
        {
            if (std::abs (points[i].second - wanted) < 1.0e-9)
            {
                size_t j = i;
                while (j + 1 < points.size() && std::abs (points[j + 1].second - wanted) < 1.0e-9)
                    ++j;
                const auto from = i == 0 ? points[i].first : edge (points[i - 1].first, points[i].first, wanted, true);
                const auto to = j + 1 == points.size() ? points[j].first : edge (points[j].first, points[j + 1].first, wanted, false);
                return within (from, to);
            }
            if (i + 1 < points.size() && (points[i].second < wanted) != (points[i + 1].second < wanted) && std::abs (points[i + 1].second - wanted) >= 1.0e-9)
                return between (points[i].first, points[i + 1].first, wanted);
        }
        // Beyond both ends, but no further than the rounding of what it shows.
        for (const auto v : { points.front().first, points.back().first })
            if (agrees (show (v)))
                return v;
        return {};
    }

    /** The value itself or the plugin's own default if they are in the stretch that reads as wanted; else its middle. */
    float within (float from, float to) const
    {
        if (number.has_value() && zeroToOne)
        {
            const auto plain = (float) (number->unit == "%" ? number->value / 100.0 : number->value);
            if (plain >= from && plain <= to)
                return plain;
        }
        const auto usual = param.getDefaultValue();
        if (usual >= from && usual <= to)
            return usual;
        if (from <= 0.0f)
            return 0.0f;
        if (to >= 1.0f)
            return 1.0f;
        return (from + to) * 0.5f;
    }

    double numberAt (float v, double otherwise) const
    {
        const auto n = readNumber (show (v), label);
        return n.has_value() ? n->value : otherwise;
    }

    /** Where it starts (`entering`) or stops reading as `wanted`, between two values. */
    float edge (float a, float b, double wanted, bool entering) const
    {
        for (int i = 0; i < 24; ++i)
        {
            const auto m = (a + b) * 0.5f;
            const bool reads = std::abs (numberAt (m, 1.0e12) - wanted) < 1.0e-9;
            (reads == entering ? b : a) = m;
        }
        return entering ? b : a;
    }

    /** The closest it can read to `wanted` between two values that read on both sides of it. */
    float between (float a, float b, double wanted) const
    {
        const auto na = numberAt (a, 0);
        for (int i = 0; i < 24; ++i)
        {
            const auto m = (a + b) * 0.5f;
            const auto n = numberAt (m, na);
            if (std::abs (n - wanted) < 1.0e-9)
                return within (edge (a, m, wanted, true), edge (m, b, wanted, false));
            ((n < wanted) == (na < wanted) ? a : b) = m;
        }
        if (number.has_value() && zeroToOne)
        {
            const auto plain = (float) (number->unit == "%" ? number->value / 100.0 : number->value);
            if (agrees (show (plain)))
                return plain;
        }
        return std::abs (numberAt (a, 1.0e12) - wanted) <= std::abs (numberAt (b, 1.0e12) - wanted) ? a : b;
    }

    /** Whether the plugin reads back the texts it shows. */
    bool readsItsOwn() const
    {
        for (const auto v : { 0.23f, 0.77f })
        {
            const auto t = show (v);
            const auto back = param.getValueForText (t);
            if (! (back >= 0.0f && back <= 1.0f) || fold (show (back)) != fold (t))
                return false;
        }
        return true;
    }

    const juce::AudioProcessorParameter& param;
    const juce::String original, text, label;
    std::optional<Number> number;
    std::vector<float> values;
    std::vector<juce::String> shown;
    bool tells = false, zeroToOne = false;
};
} // namespace

std::optional<float> valueForText (const juce::AudioProcessorParameter& param, const juce::String& text)
{
    if (text.trim().isEmpty())
        return {};
    return Reader (param, text).find();
}

juce::String rangeText (const juce::AudioProcessorParameter& param)
{
    const auto label = param.getLabel();
    auto at = [&] (float v) {
        const auto t = param.getText (v, kTextLength).trim();
        return label.isEmpty() || t.endsWithIgnoreCase (label) ? t : t + " " + label;
    };
    const auto a = at (0.0f), b = at (1.0f);
    return a == b ? juce::String() : a + " to " + b;
}

// --- Self test -----------------------------------------------------------------------------------

namespace
{
/** A parameter that shows and reads as told. */
struct Fake final : juce::AudioProcessorParameter
{
    std::function<juce::String (float)> shows;
    std::function<float (const juce::String&)> reads;
    juce::String unit;
    int steps = 0;
    float usual = 0, now = 0;

    float getValue() const override { return now; }
    void setValue (float v) override { now = v; }
    float getDefaultValue() const override { return usual; }
    juce::String getName (int) const override { return "Fake"; }
    juce::String getLabel() const override { return unit; }
    juce::String getText (float v, int) const override { return shows (v); }
    float getValueForText (const juce::String& t) const override { return reads (t); }
    int getNumSteps() const override { return steps > 0 ? steps : juce::AudioProcessorParameter::getNumSteps(); }
};
} // namespace

int paramTextSelfTest()
{
    int bad = 0;
    auto check = [&] (const char* what, const Fake& p, const char* text, double wanted, double margin) {
        const auto v = valueForText (p, juce::String::fromUTF8 (text));
        const bool good = wanted < 0 ? ! v.has_value() : v.has_value() && std::abs (*v - wanted) <= margin;
        if (! good)
            std::cout << "  " << what << " \"" << text << "\": " << (v.has_value() ? juce::String (*v, 5) : juce::String ("refused")) << ", expected " << wanted << std::endl;
        bad += good ? 0 : 1;
    };
    const auto deaf = [] (const juce::String&) { return 0.0f; };
    const auto plain = [] (const juce::String& t) { return t.getFloatValue(); }; // JUCE's, for a plugin that does not read

    // As ShaperBox 3: shows 0.00 to 1.00 and answers 0 to any text.
    Fake mix;
    mix.shows = [] (float v) { return juce::String (v, 2); };
    mix.reads = deaf;
    mix.now = mix.usual = 1.0f;
    check ("0 to 1", mix, "0.50", 0.5, 1e-6);
    check ("0 to 1", mix, "0,5", 0.5, 1e-6);
    check ("0 to 1", mix, "1", 1.0, 1e-6);
    check ("0 to 1", mix, "0", 0.0, 1e-6);
    check ("0 to 1", mix, "0.333", 0.333, 1e-6);
    check ("0 to 1", mix, "100 %", 1.0, 1e-6);
    check ("0 to 1", mix, "35%", 0.35, 1e-6);
    check ("0 to 1", mix, "On", 1.0, 1e-6);
    check ("0 to 1", mix, "off", 0.0, 1e-6);
    check ("0 to 1", mix, "7", -1, 0);
    check ("0 to 1", mix, "Saw", -1, 0);

    // Shows its units, reads nothing (0, or JUCE's plain number).
    for (int i = 0; i < 2; ++i)
    {
        Fake threshold;
        threshold.shows = [] (float v) { return juce::String (-60.0f + 60.0f * v, 1); };
        threshold.unit = "dB";
        threshold.usual = 0.7f;
        threshold.reads = i == 0 ? std::function<float (const juce::String&)> (deaf) : plain;
        check ("dB", threshold, "-12 dB", 0.8, 1e-3);
        check ("dB", threshold, "\xe2\x88\x92" "12,0 dB", 0.8, 1e-3);
        check ("dB", threshold, "-18", 0.7, 1e-6);
        check ("dB", threshold, "0 dB", 1.0, 1e-3);
        check ("dB", threshold, "-60", 0.0, 1e-3);
        check ("dB", threshold, "6 dB", -1, 0);

        Fake cutoff;
        cutoff.shows = [] (float v) {
            const auto hz = 20.0 * std::pow (1000.0, (double) v);
            return hz >= 1000 ? juce::String (hz / 1000.0, 2) + " kHz" : juce::String (juce::roundToInt (hz)) + " Hz";
        };
        cutoff.reads = threshold.reads;
        check ("Hz", cutoff, "200 Hz", 1.0 / 3, 2e-3);
        check ("Hz", cutoff, "2 kHz", 2.0 / 3, 2e-3);
        check ("Hz", cutoff, "2000 Hz", 2.0 / 3, 2e-3);
        check ("Hz", cutoff, "2.5 kHz", std::log10 (125.0) / 3, 2e-3);
        cutoff.now = 0.9f; // now it shows kHz: a bare number is that
        check ("Hz", cutoff, "2", 2.0 / 3, 2e-3);

        Fake shape;
        shape.steps = 4;
        shape.shows = [] (float v) { return juce::StringArray { "Sine", "Saw", "1/8", "1/8 T" }[juce::roundToInt (v * 3)]; };
        shape.reads = threshold.reads;
        check ("names", shape, "saw", 1.0 / 3, 1e-6);
        check ("names", shape, "1/8", 2.0 / 3, 1e-6);
        check ("names", shape, "1/8T", 1.0, 1e-6);
        check ("names", shape, "Square", -1, 0);

        // Only 2, 4, 8 or 12: the closest, and the answer says which.
        Fake ratio;
        ratio.steps = 4;
        ratio.shows = [] (float v) { return juce::StringArray { "2:1", "4:1", "8:1", "12:1" }[juce::roundToInt (v * 3)]; };
        ratio.reads = threshold.reads;
        check ("ratio", ratio, "4:1", 1.0 / 3, 1e-6);
        check ("ratio", ratio, "9:1", 2.0 / 3, 0.17);
    }
    // -inf at the bottom of a fader.
    Fake fader;
    fader.shows = [] (float v) { return v <= 0.0f ? juce::String ("-inf dB") : juce::String (40.0 * std::log10 ((double) v), 1) + " dB"; };
    fader.reads = deaf;
    check ("fader", fader, "-inf", 0.0, 1e-6);
    check ("fader", fader, "-6 dB", std::pow (10.0, -6.0 / 40), 3e-3);
    if (bad > 0)
    {
        std::cout << "FAIL a plugin that cannot read text gets the wrong value (" << bad << ")" << std::endl;
        return 110;
    }

    // One that reads well keeps its own answer, to the digit, also for what only it understands.
    Fake good;
    good.shows = [] (float v) { return juce::String (-60.0f + 60.0f * v, 1) + " dB"; };
    good.reads = [] (const juce::String& t) {
        return t.containsIgnoreCase ("loud") ? 0.9f : juce::jlimit (0.0f, 1.0f, (t.getFloatValue() + 60.0f) / 60.0f);
    };
    check ("reads", good, "-12.34 dB", (60.0 - 12.34) / 60, 1e-6);
    check ("reads", good, "loud", 0.9, 1e-6);
    check ("reads", good, "6 dB", 1.0, 1e-6); // its own clamp
    if (bad > 0)
    {
        std::cout << "FAIL a plugin that reads its texts does not get its own answer" << std::endl;
        return 111;
    }

    // One that shows the same whatever is asked: a plain number is the value; a text it answers 0 to is refused.
    Fake mute;
    mute.shows = [] (float) { return juce::String ("-3 dB"); };
    mute.reads = deaf;
    check ("mute", mute, "0.25", 0.25, 1e-6);
    check ("mute", mute, "-3 dB", -1, 0);
    if (bad > 0 || rangeText (mute).isNotEmpty() || rangeText (good) != "-60.0 dB to 0.0 dB")
    {
        std::cout << "FAIL a plugin that shows nothing useful, or a range" << std::endl;
        return 112;
    }
    std::cout << "plugin values from text: plugins that cannot read them, that can, and that show nothing: right" << std::endl;
    return 0;
}
} // namespace fh
