package ai.jarvis.phone

import kotlin.math.abs
import kotlin.math.roundToInt

// ============================== the comfort ("feel") forecast ==============================
// "T-shirt weather now, hoodie weather by 6 pm": what the next hours will feel like to you, in clothes. Jarvis's own estimate,
// worked out on the phone from the hourly forecast the app already has (/api/weather: temperature, rain chance, conditions),
// and labelled as Jarvis's on every screen that shows it. It is never mixed into NWS text.
//
// The hourly forecast carries air temperature only, so the felt temperature is the hour's temperature plus how far "feels like"
// is off right now (wind, humidity), faded out over the next six hours. Wet hours feel colder. The person's own shift (runs cold
// or warm, nudged by "felt colder" / "felt warmer") moves every hour before it is put into a clothing band.
// No Android imports here: the JVM tests call all of it.

object Comfort {
    /** The shift is in °F, kept within this. Negative: runs cold (everything feels colder). */
    const val MAX_SHIFT = 12
    /** The presets on the card, and how far one "felt colder / warmer" tap moves it. */
    const val PRESET = 5
    const val NUDGE = 2
    /** How many hours ahead the forecast looks. */
    const val WINDOW = 18

    /** Clothing bands by personal felt temperature (°F), cold to hot. lo is where the band starts. color: ARGB for the card. */
    enum class Tier(val word: String, val wear: String, val short: String, val lo: Int, val color: Long) {
        Bundle("Bundle-up weather", "a heavy coat, hat and gloves", "Bundle up", Int.MIN_VALUE, 0xFF9FB6FF),
        Coat("Coat weather", "a warm coat", "Coat", 32, 0xFF6BB8FF),
        Jacket("Jacket weather", "a jacket", "Jacket", 45, 0xFF5FD0E0),
        Hoodie("Hoodie weather", "a hoodie or light jacket", "Hoodie", 55, 0xFF6FE0B0),
        Sleeves("Long-sleeve weather", "long sleeves", "Long sleeves", 63, 0xFFB8E07A),
        Tee("T-shirt weather", "a T-shirt", "T-shirt", 70, 0xFFFFD36B),
        Shorts("Shorts weather", "shorts and a T-shirt", "Shorts", 78, 0xFFFFB347),
        Hot("Too-hot weather", "the lightest clothes you have, and water", "Hot", 90, 0xFFFF7A59);

        companion object { fun of(f: Int): Tier = entries.last { f >= it.lo } }
    }

    /** One hour as it will feel to this person. felt is °F. score: 0 (miserable) to 10 (perfect). */
    data class FeltHour(val time: String, val felt: Int, val tier: Tier, val wet: Boolean, val snowy: Boolean, val score: Int)

    /** A run of hours in the same band. from: its first hour; to: the hour after its last (null when it runs to the window's end). */
    data class Span(val tier: Tier, val from: String, val to: String?, val hours: Int)

    data class Forecast(val headline: String, val now: Tier, val spans: List<Span>, val best: FeltHour?, val gear: String?, val hours: List<FeltHour>) {
        /** What to wear right now, as a sentence. */
        val wear get() = "Wear ${now.wear}" + (gear?.let { ". $it" } ?: "")
    }

    fun clampShift(s: Int) = s.coerceIn(-MAX_SHIFT, MAX_SHIFT)

    private fun celsius(unitT: String) = unitT.contains('C', ignoreCase = true)
    private fun toF(v: Int, c: Boolean): Double = if (c) v * 9.0 / 5.0 + 32.0 else v.toDouble()
    private fun wetWords(c: String) = listOf("rain", "drizzle", "shower", "storm", "thunder").any { it in c.lowercase() }
    private fun snowWords(c: String) = listOf("snow", "sleet", "ice", "freezing").any { it in c.lowercase() }

    /** How much of right now's feels-like gap carries to hour k: all of it for 2 hours, none from hour 6. */
    fun carry(k: Int): Double = when { k <= 2 -> 1.0; k >= 6 -> 0.0; else -> (6 - k) / 4.0 }

    /** The next hours as they will feel to this person (shift in °F). Hours with no temperature are left out. */
    fun hours(w: Weather, shift: Int): List<FeltHour> {
        val c = celsius(w.unitT)
        val gap = if (w.temp != null && w.feels != null) toF(w.feels, c) - toF(w.temp, c) else 0.0
        return w.hours.take(WINDOW).mapIndexedNotNull { k, h ->
            val t = (if (k == 0 && w.temp != null) w.temp else h.temp) ?: return@mapIndexedNotNull null
            val wet = (h.rain ?: 0) >= 50 || wetWords(h.cond)
            val snowy = snowWords(h.cond)
            val felt = (toF(t, c) + gap * carry(k) + clampShift(shift) - (if (wet) 3 else 0)).roundToInt()
            FeltHour(h.time, felt, Tier.of(felt), wet, snowy, score(felt, wet, snowy))
        }
    }

    /** 10 at a felt 70°F, a point off for every 4° away, 3 off when wet, 2 more for snow. */
    fun score(felt: Int, wet: Boolean, snowy: Boolean): Int =
        (10.0 - abs(felt - 70) / 4.0 - (if (wet) 3 else 0) - (if (snowy) 2 else 0)).roundToInt().coerceIn(0, 10)

    /** Runs of the same band; a single hour between two runs of the same band joins them (no one changes for an hour). */
    fun spans(hs: List<FeltHour>): List<Span> {
        if (hs.isEmpty()) return emptyList()
        val tiers = hs.map { it.tier }.toMutableList()
        for (i in 1 until tiers.size - 1) if (tiers[i - 1] == tiers[i + 1] && tiers[i] != tiers[i - 1]) tiers[i] = tiers[i - 1]
        val out = mutableListOf<Span>()
        var start = 0
        for (i in 1..tiers.size) if (i == tiers.size || tiers[i] != tiers[start]) {
            out += Span(tiers[start], hs[start].time, hs.getOrNull(i)?.time, i - start)
            start = i
        }
        return out
    }

    /** The hour of a "2026-12-08T14:00" time, or null. */
    private fun hourOf(t: String) = t.substringAfter('T', "").take(2).toIntOrNull()

    /**
     * The forecast for the card and the briefing, or null without at least three hours. Headline: "Hoodie weather all day" or
     * "T-shirt weather now, hoodie weather by 6 pm". best: the most comfortable daytime hour (7 am to 8 pm), earliest on a tie.
     */
    fun forecast(w: Weather, shift: Int): Forecast? {
        val hs = hours(w, shift)
        if (hs.size < 3) return null
        val sp = spans(hs)
        val now = sp.first().tier
        val headline = if (sp.size == 1) now.word + (if (hs.size >= 12) " all day" else " for now")
            else "${now.word} now, ${sp[1].tier.word.lowercase()} by ${hourName(sp[1].from)}"
        val day = hs.filter { h -> hourOf(h.time)?.let { it in 7..20 } == true }
        val best = day.takeIf { it.size >= 2 }?.maxWithOrNull(compareBy<FeltHour> { it.score }.thenByDescending { hs.indexOf(it) })
        val snow = hs.firstOrNull { it.snowy }
        val wet = hs.firstOrNull { it.wet }
        val gear = when {
            snow != null -> if (snow === hs.first()) "Boots, it's snowy" else "Boots from ${hourName(snow.time)}"
            wet != null -> if (wet === hs.first()) "Bring an umbrella" else "Umbrella from ${hourName(wet.time)}"
            else -> null
        }
        return Forecast(headline, now, sp, best, gear, hs)
    }

    /** "Tuned for you: runs 4° cold" in the person's unit, or "average" at no shift. */
    fun tuneText(shift: Int, unitT: String): String {
        val s = clampShift(shift)
        if (s == 0) return "Tuned for you: average"
        val deg = if (celsius(unitT)) (abs(s) * 5.0 / 9.0).roundToInt().coerceAtLeast(1) else abs(s)
        return "Tuned for you: runs $deg° ${if (s < 0) "cold" else "warm"}"
    }

    /** "Now to 3 pm", "3 pm to 6 pm", "From 10 pm": a span's time range for the card's list. */
    fun rangeText(s: Span, first: Boolean): String = when {
        first && s.to == null -> "Next ${s.hours} hours"
        first -> "Now to ${hourName(s.to!!)}"
        s.to == null -> "From ${hourName(s.from)}"
        else -> "${hourName(s.from)} to ${hourName(s.to)}"
    }
}
