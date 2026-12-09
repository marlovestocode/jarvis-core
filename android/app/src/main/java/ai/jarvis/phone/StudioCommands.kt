package ai.jarvis.phone

import kotlin.math.roundToInt
import kotlin.random.Random

// Jarvis in the studio (Studio*.kt): say or type what you want ("make a trap beat", "tempo 140", "write a bassline",
// "more reverb on the keys", "mute track 2") and it is done to the project on the phone, nothing sent anywhere. Also the
// genre starting points and the chord/bass writer the commands use. Plain Kotlin, tested on the JVM.

enum class Genre(val label: String, val bpm: Float, val swing: Float, val kit: Kit, val bassRhythm: String, val progMinor: IntArray, val progMajor: IntArray) {
    Trap("Trap", 140f, 0.5f, Kit.Trap, "X.......x.....x.", intArrayOf(0, 5, 2, 6), intArrayOf(5, 3, 0, 4)),
    BoomBap("Boom bap", 90f, 0.58f, Kit.BoomBap, "X.....x...X.....", intArrayOf(0, 3, 5, 4), intArrayOf(1, 4, 0, 5)),
    House("House", 124f, 0.52f, Kit.House, "..X...X...X...X.", intArrayOf(0, 5, 6, 4), intArrayOf(0, 4, 5, 3)),
    LoFi("Lo-fi", 80f, 0.62f, Kit.BoomBap, "X.......X..x....", intArrayOf(1, 4, 0, 5), intArrayOf(1, 4, 0, 0)),
    Drill("Drill", 142f, 0.5f, Kit.Trap, "X..x......X..x..", intArrayOf(0, 6, 5, 4), intArrayOf(5, 4, 3, 4)),
    Reggaeton("Reggaeton", 95f, 0.5f, Kit.Studio, "X..X..X.X..X..X.", intArrayOf(0, 5, 2, 6), intArrayOf(0, 4, 5, 3));

    /** One bar of drums per pad: X accent, x normal, o ghost, . off. */
    fun drums(): Map<Pad, String> = when (this) {
        Trap -> mapOf(Pad.Kick to "X.....x...x.....", Pad.Clap to "........X.......", Pad.Snare to "........x.......",
            Pad.HatClosed to "x.x.x.x.x.x.xxxx", Pad.HatOpen to "..............x.", Pad.Bass808 to "X.....x...x.....")
        BoomBap -> mapOf(Pad.Kick to "X.....x..X......", Pad.Snare to "....X.......X...", Pad.HatClosed to "x.x.x.x.x.x.x.x.", Pad.HatOpen to "......o.........")
        House -> mapOf(Pad.Kick to "X...X...X...X...", Pad.Clap to "....X.......X...", Pad.HatOpen to "..X...X...X...X.", Pad.HatClosed to "x.o.x.o.x.o.x.o.", Pad.Rim to "...........o..o.")
        LoFi -> mapOf(Pad.Kick to "X......x..X.....", Pad.Snare to "....X.......X...", Pad.HatClosed to "x.o.x.o.x.o.x.oo", Pad.Rim to "...........o....")
        Drill -> mapOf(Pad.Kick to "X.........X.....", Pad.Snare to "......X.......X.", Pad.HatClosed to "x..x..x.x..x..x.", Pad.Bass808 to "X.........X.....", Pad.Rim to "...o.........o..")
        Reggaeton -> mapOf(Pad.Kick to "X...X...X...X...", Pad.Snare to "...x..x....x..x.", Pad.HatClosed to "x.x.x.x.x.x.x.x.", Pad.Rim to "...o..o....o..o.")
    }
}

object StudioWriter {
    private fun vel(c: Char) = when (c) { 'X' -> 1f; 'x' -> 0.75f; 'o' -> 0.45f; else -> 0f }

    /** Lays the genre's drum bar across every bar of the loop, sets tempo, swing and kit. Clears the drums first. */
    fun beat(s: Song, g: Genre) {
        s.bpm = g.bpm; s.swing = g.swing; s.kit = g.kit
        for (r in s.drums) r.fill(0f)
        for ((pad, bar) in g.drums()) for (b in 0 until s.bars) for ((i, c) in bar.withIndex()) s.drums[pad.ordinal][b * STEPS_PER_BAR + i] = vel(c)
        // trap and drill 808s are tuned to the key's root (relative to the 808's A)
        s.padTune[Pad.Bass808.ordinal] = ((s.key - 9 + 18) % 12) - 6
        s.touch()
    }

    /** Scale degree [d] (0-based, may run past 7) in the song's key, as a MIDI note from [base]. */
    fun degree(s: Song, d: Int, base: Int): Int {
        val sc = s.scale()
        val oct = Math.floorDiv(d, 7); val i = Math.floorMod(d, 7)
        return base + s.key + sc[i] + 12 * oct
    }

    /** One chord per bar, each a triad (plus the 7th on lo-fi) voiced close around middle C, held the whole bar. */
    fun chords(s: Song, g: Genre?) {
        val prog = (if (s.minor) g?.progMinor else g?.progMajor) ?: if (s.minor) intArrayOf(0, 5, 2, 6) else intArrayOf(0, 4, 5, 3)
        val out = ArrayList<StudioNote>()
        for (b in 0 until s.bars) {
            val d = prog[b % prog.size]
            val tones = if (g == Genre.LoFi) listOf(0, 2, 4, 6) else listOf(0, 2, 4)
            var notes = tones.map { degree(s, d + it, 48) }
            // keep the voicing between G3 and A#4 so the chords don't climb as the degree rises
            notes = notes.map { n -> var x = n; while (x > 70) x -= 12; while (x < 55) x += 12; x }.sorted()
            for (n in notes) out += StudioNote(b * STEPS_PER_BAR, STEPS_PER_BAR, n, 0.62f)
        }
        s.keys = out; s.touch()
    }

    /** Bass on the chord roots, in the genre's rhythm; each note lasts until the next one (or the bar's end). */
    fun bass(s: Song, g: Genre?) {
        val prog = (if (s.minor) g?.progMinor else g?.progMajor) ?: if (s.minor) intArrayOf(0, 5, 2, 6) else intArrayOf(0, 4, 5, 3)
        val rhythm = g?.bassRhythm ?: "X.......x.......".let { it }
        val hits = rhythm.withIndex().filter { it.value != '.' }.map { it.index }
        val out = ArrayList<StudioNote>()
        for (b in 0 until s.bars) {
            val root = degree(s, prog[b % prog.size], 36).let { if (it > 45) it - 12 else it }
            for ((k, h) in hits.withIndex()) {
                val next = hits.getOrNull(k + 1) ?: STEPS_PER_BAR
                out += StudioNote(b * STEPS_PER_BAR + h, (next - h).coerceAtLeast(1), root, if (rhythm[h] == 'X') 0.95f else 0.75f)
            }
        }
        s.bass = out; s.touch()
    }

    /** Small, repeatable velocity changes on every drum hit, so a programmed beat stops sounding programmed. */
    fun humanize(s: Song, seed: Int = 7) {
        val r = Random(seed)
        for (row in s.drums) for (i in row.indices) if (row[i] > 0f) row[i] = (row[i] * (0.86f + r.nextFloat() * 0.18f)).coerceIn(0.2f, 1f)
        s.touch()
    }

    /** Puts [pad] on a rhythm across the loop. */
    fun place(s: Song, pad: Pad, every: Int, offset: Int = 0, vel: Float = 0.8f) {
        for (st in 0 until s.loopSteps()) if ((st - offset) >= 0 && (st - offset) % every == 0) s.drums[pad.ordinal][st] = vel
        s.touch()
    }
}

object StudioCommands {
    sealed interface Action
    data object Play : Action
    data object Stop : Action
    data class Record(val track: Int) : Action
    data object Export : Action
    data class Result(val said: String, val action: Action? = null, val changed: Boolean = true)

    private val NUM = Regex("(-?\\d+(?:\\.\\d+)?)")
    private val WORDS = mapOf("one" to 1, "two" to 2, "three" to 3, "four" to 4, "five" to 5, "six" to 6, "seven" to 7, "eight" to 8,
        "nine" to 9, "ten" to 10, "twelve" to 12, "sixteen" to 16)
    private val KEYS = mapOf("c" to 0, "c#" to 1, "c sharp" to 1, "db" to 1, "d flat" to 1, "d" to 2, "d#" to 3, "d sharp" to 3, "eb" to 3, "e flat" to 3,
        "e" to 4, "f" to 5, "f#" to 6, "f sharp" to 6, "gb" to 6, "g flat" to 6, "g" to 7, "g#" to 8, "g sharp" to 8, "ab" to 8, "a flat" to 8,
        "a" to 9, "a#" to 10, "a sharp" to 10, "bb" to 10, "b flat" to 10, "b" to 11)
    private val PADWORDS = listOf(
        Pad.HatOpen to listOf("open hat", "open hats", "open hi hat", "open hi hats", "open hihat", "open hihats", "open hi-hat", "open hi-hats"),
        Pad.HatClosed to listOf("closed hat", "hi hat", "hihat", "hi-hat", "hats", "hat"),
        Pad.Bass808 to listOf("808"), Pad.Kick to listOf("kick", "kicks", "bass drum"), Pad.Snare to listOf("snare", "snares"),
        Pad.Clap to listOf("clap", "claps"), Pad.Tom to listOf("tom", "toms"), Pad.Rim to listOf("rim", "rimshot", "rim shot"),
    )

    private fun num(t: String): Float? = NUM.find(t)?.groupValues?.get(1)?.toFloatOrNull() ?: WORDS.entries.firstOrNull { Regex("\\b${it.key}\\b").containsMatchIn(t) }?.value?.toFloat()
    private fun padIn(t: String): Pad? = PADWORDS.firstOrNull { (_, ws) -> ws.any { Regex("\\b${Regex.escape(it)}\\b").containsMatchIn(t) } }?.first
    private fun genreIn(t: String): Genre? = when {
        "trap" in t -> Genre.Trap
        "boom bap" in t || "boombap" in t || "boom-bap" in t || "hip hop" in t || "hip-hop" in t -> Genre.BoomBap
        "house" in t || "dance" in t || "edm" in t -> Genre.House
        "lo-fi" in t || "lofi" in t || "lo fi" in t || "chill" in t -> Genre.LoFi
        "drill" in t -> Genre.Drill
        "reggaeton" in t || "dembow" in t -> Genre.Reggaeton
        else -> null
    }
    /** The mixer channel a phrase names, or null. */
    fun channelIn(s: Song, t: String): Int? {
        Regex("\\btrack (\\d+)\\b").find(t)?.let { m -> val n = m.groupValues[1].toInt(); if (n in 1..AUDIO_TRACKS) return CH_AUDIO + n - 1 }
        WORDS.entries.firstOrNull { Regex("\\btrack ${it.key}\\b").containsMatchIn(t) }?.let { if (it.value in 1..AUDIO_TRACKS) return CH_AUDIO + it.value - 1 }
        s.channels.withIndex().firstOrNull { (i, c) -> i >= CH_AUDIO && c.name.isNotBlank() && c.name != Song.defaultName(i) && c.name.lowercase() in t }?.let { return it.index }
        return when {
            Regex("\\b(drums?|beat|kit)\\b").containsMatchIn(t) -> CH_DRUMS
            Regex("\\b(bass|bassline|bass line)\\b").containsMatchIn(t) && !t.contains("bass drum") -> CH_BASS
            Regex("\\b(keys|chords|piano|synth|pad)\\b").containsMatchIn(t) -> CH_KEYS
            Regex("\\b(vocals?|vox|voice|mic)\\b").containsMatchIn(t) -> (0 until AUDIO_TRACKS).firstOrNull { s.hasAudio(it) }?.let { CH_AUDIO + it } ?: CH_AUDIO
            else -> null
        }
    }

    fun run(s: Song, said: String): Result {
        val t = " " + said.lowercase().replace(Regex("[^a-z0-9#.\\- ]"), " ").replace(Regex("\\s+"), " ").trim() + " "
        val g = genreIn(t)
        val wantsChords = Regex("\\b(chords?|progression|keys)\\b").containsMatchIn(t)
        val wantsBass = Regex("\\b(bass ?line|bass)\\b").containsMatchIn(t) && !t.contains("bass drum")

        // transport
        if (Regex("^ (play|start|go|play it|let'?s hear it) $").containsMatchIn(t)) return Result("Playing", Play, false)
        if (Regex("^ (stop|pause|stop it) $").containsMatchIn(t)) return Result("Stopped", Stop, false)
        if (Regex("\\b(record|recording)\\b").containsMatchIn(t) && !Regex("\\b(pads?|drums)\\b").containsMatchIn(t)) {
            val ch = channelIn(s, t)?.takeIf { it >= CH_AUDIO } ?: (CH_AUDIO + ((0 until AUDIO_TRACKS).firstOrNull { !s.hasAudio(it) } ?: 0))
            return Result("Recording on ${s.channels[ch].name}", Record(ch - CH_AUDIO), false)
        }
        if (Regex("\\b(export|bounce|save it as|render)\\b").containsMatchIn(t)) return Result("Exporting the mix", Export, false)

        // a whole beat from a genre, with chords and bass if asked for
        if (g != null && (Regex("\\b(beat|make|give|start|do|drums?|instrumental|track|song)\\b").containsMatchIn(t))) {
            keyIn(t)?.let { (k, m) -> s.key = k; if (m != null) s.minor = m }
            StudioWriter.beat(s, g)
            val full = Regex("\\b(full|whole|everything|instrumental|song)\\b").containsMatchIn(t)
            if (wantsChords || full) StudioWriter.chords(s, g)
            if (wantsBass || full) StudioWriter.bass(s, g)
            val extra = listOfNotNull("chords".takeIf { wantsChords || full }, "bass".takeIf { wantsBass || full })
            return Result("${g.label} beat at ${g.bpm.toInt()} BPM" + (if (extra.isNotEmpty()) " with " + extra.joinToString(" and ") else "") + ", in ${s.keyName()}")
        }

        // EQ by words: highs, lows, mids, a frequency, a low cut, flat
        eqMove(s, t)?.let { return it }

        // key and transpose
        Regex("\\btranspose (up|down) ?(\\d+)?").find(t)?.let { m ->
            val n = (m.groupValues[2].toIntOrNull() ?: 1) * if (m.groupValues[1] == "down") -1 else 1
            s.key = Math.floorMod(s.key + n, 12)
            s.bass = s.bass.map { it.copy(pitch = (it.pitch + n).coerceIn(0, 127)) }; s.keys = s.keys.map { it.copy(pitch = (it.pitch + n).coerceIn(0, 127)) }
            s.padTune[Pad.Bass808.ordinal] = (s.padTune[Pad.Bass808.ordinal] + n).coerceIn(-24, 24)
            s.touch()
            return Result("Transposed ${if (n > 0) "up" else "down"} ${kotlin.math.abs(n)}, now in ${s.keyName()}")
        }
        if (Regex("\\b(key|in [a-g](#| sharp| flat|b)? (minor|major))\\b").containsMatchIn(t)) keyIn(t)?.let { (k, m) ->
            s.key = k; if (m != null) s.minor = m; s.touch()
            return Result("Key set to ${s.keyName()}. New chords and bass will follow it.")
        }

        // writing parts
        if (wantsChords && Regex("\\b(write|make|add|give|some|chords?|progression)\\b").containsMatchIn(t) && !Regex("\\b(clear|remove|delete|mute|solo|reverb|delay|louder|quieter|turn)\\b").containsMatchIn(t)) {
            StudioWriter.chords(s, g); return Result("Wrote ${s.bars} bars of chords in ${s.keyName()}")
        }
        if (wantsBass && Regex("\\b(write|make|add|give)\\b").containsMatchIn(t)) { StudioWriter.bass(s, g); return Result("Wrote a bassline on the chord roots") }
        if (Regex("\\bhumani[sz]e\\b").containsMatchIn(t)) { StudioWriter.humanize(s, (s.version % 1000).toInt()); return Result("Humanized the drum velocities") }

        // tempo, swing, length
        if (Regex("\\b(tempo|bpm)\\b").containsMatchIn(t)) num(t)?.let { b -> s.bpm = b.coerceIn(40f, 240f); s.touch(); return Result("Tempo ${s.bpm.toInt()} BPM") }
        if (Regex("\\b(faster|speed it up|speed up)\\b").containsMatchIn(t)) { s.bpm = (s.bpm + 5).coerceAtMost(240f); s.touch(); return Result("Tempo ${s.bpm.toInt()} BPM") }
        if (Regex("\\b(slower|slow it down|slow down)\\b").containsMatchIn(t)) { s.bpm = (s.bpm - 5).coerceAtLeast(40f); s.touch(); return Result("Tempo ${s.bpm.toInt()} BPM") }
        if ("swing" in t) {
            val v = when { Regex("\\bno swing|straight\\b").containsMatchIn(t) -> 50f; "more" in t -> s.swing * 100 + 5; "less" in t -> s.swing * 100 - 5; else -> num(t) ?: 58f }
            s.swing = (v / 100f).coerceIn(0.5f, 0.75f); s.touch(); return Result("Swing ${(s.swing * 100).toInt()}%")
        }
        Regex("\\b(\\d+|${WORDS.keys.joinToString("|")}) bars?\\b").find(t)?.let { m ->
            val n = m.groupValues[1].toIntOrNull() ?: WORDS[m.groupValues[1]] ?: return@let
            s.bars = n.coerceIn(1, MAX_BARS); s.touch(); return Result("Loop is ${s.bars} bar${if (s.bars == 1) "" else "s"}")
        }
        Kit.entries.firstOrNull { "${it.label.lowercase()} kit" in t }?.let { s.kit = it; s.touch(); return Result("${it.label} kit") }

        // clearing
        if (Regex("\\b(clear|remove|delete|wipe|get rid of)\\b").containsMatchIn(t)) {
            val pad = padIn(t)
            when {
                Regex("\\b(everything|all|whole thing)\\b").containsMatchIn(t) -> { for (r in s.drums) r.fill(0f); s.bass = emptyList(); s.keys = emptyList(); s.touch(); return Result("Cleared the drums, bass and keys. Recorded tracks are kept.") }
                pad != null -> { s.drums[pad.ordinal].fill(0f); s.touch(); return Result("Cleared the ${pad.label.lowercase()}") }
            }
            when (val ch = channelIn(s, t)) {
                CH_DRUMS -> { for (r in s.drums) r.fill(0f); s.touch(); return Result("Cleared the drums") }
                CH_BASS, CH_KEYS -> { s.setNotes(ch, emptyList()); return Result("Cleared the ${s.channels[ch].name.lowercase()}") }
                null -> {}
                else -> return Result("To delete a recording, hold its track in Tracks, so nothing recorded goes by accident.", changed = false)
            }
        }

        // placing a drum on a rhythm
        padIn(t)?.let { pad ->
            if (!Regex("\\b(add|put|place|give|on|every)\\b").containsMatchIn(t)) return@let
            val (every, off, what) = when {
                Regex("\\b(2 and 4|two and four|backbeat)\\b").containsMatchIn(t) -> Triple(8, 4, "on 2 and 4")
                Regex("\\boff ?beats?\\b").containsMatchIn(t) -> Triple(4, 2, "on the off-beats")
                Regex("\\b(16ths?|sixteenths?)\\b").containsMatchIn(t) -> Triple(1, 0, "on every 16th")
                Regex("\\b(8ths?|eighths?)\\b").containsMatchIn(t) -> Triple(2, 0, "on every 8th")
                Regex("\\b(every bar|each bar|the one)\\b").containsMatchIn(t) -> Triple(16, 0, "on every bar")
                else -> Triple(4, 0, "on every beat")
            }
            StudioWriter.place(s, pad, every, off)
            return Result("${pad.label} $what")
        }

        // mixer moves
        val ch = channelIn(s, t)
        val name = ch?.let { s.channels[it].name }
        if (Regex("\\bunmute\\b").containsMatchIn(t)) { padIn(t)?.let { s.padLevel[it.ordinal] = 1f; s.touch(); return Result("${it.label} back on") }; if (ch != null) { s.set(ch) { it.copy(mute = false) }; return Result("$name unmuted") } }
        if (Regex("\\bmute\\b").containsMatchIn(t)) { padIn(t)?.let { s.padLevel[it.ordinal] = 0f; s.touch(); return Result("${it.label} muted") }; if (ch != null) { s.set(ch) { it.copy(mute = true) }; return Result("$name muted") } }
        if (Regex("\\b(unsolo|un-solo)\\b").containsMatchIn(t)) { for (i in 0 until CHANNELS) s.channels[i] = s.channels[i].copy(solo = false); s.touch(); return Result("Solo off") }
        if (Regex("\\bsolo\\b").containsMatchIn(t) && ch != null) { s.set(ch) { it.copy(solo = true) }; return Result("$name solo") }
        for ((fx, label) in listOf("reverb" to "Reverb", "delay" to "Delay", "echo" to "Delay")) if (fx in t) {
            val c = ch ?: CH_KEYS
            val up = !Regex("\\b(less|no|remove|turn down|dry)\\b").containsMatchIn(t)
            val none = Regex("\\b(no|remove|dry)\\b").containsMatchIn(t)
            s.set(c) { x -> if (label == "Reverb") x.copy(reverb = if (none) 0f else (x.reverb + if (up) 0.12f else -0.12f).coerceIn(0f, 1f))
                else x.copy(delay = if (none) 0f else (x.delay + if (up) 0.12f else -0.12f).coerceIn(0f, 1f)) }
            val v = if (label == "Reverb") s.channels[c].reverb else s.channels[c].delay
            return Result("$label on ${s.channels[c].name} at ${(v * 100).toInt()}%")
        }
        if (ch != null && Regex("\\b(louder|turn up|up|boost|more)\\b").containsMatchIn(t)) { s.set(ch) { it.copy(volume = (it.volume + 3f).coerceAtMost(6f)) }; return Result("$name ${fmtDb(s.channels[ch].volume)}") }
        if (ch != null && Regex("\\b(quieter|softer|turn down|down|lower|less)\\b").containsMatchIn(t)) { s.set(ch) { it.copy(volume = (it.volume - 3f).coerceAtLeast(-60f)) }; return Result("$name ${fmtDb(s.channels[ch].volume)}") }
        if (ch != null) Regex("\\bpan\\b.*\\b(left|right|center|centre|middle)\\b").find(t)?.let { m ->
            val p = when (m.groupValues[1]) { "left" -> -0.6f; "right" -> 0.6f; else -> 0f }
            s.set(ch) { it.copy(pan = p) }; return Result("$name panned ${m.groupValues[1]}")
        }
        if (Regex("\\bmetronome|click\\b").containsMatchIn(t)) { s.metronome = !Regex("\\b(off|no|stop)\\b").containsMatchIn(t); s.touch(); return Result("Metronome ${if (s.metronome) "on" else "off"}") }

        return Result("I didn't catch a studio move in that. Try \"make a trap beat with chords\", \"tempo 140\", \"write a bassline\" or \"more reverb on the keys\".", changed = false)
    }

    private fun bandNear(e: EqSet, hz: Float): Int =
        e.bands.indices.filter { e.bands[it].type == BandType.Bell }.minByOrNull { kotlin.math.abs(kotlin.math.ln(e.bands[it].hz / hz)) } ?: 3

    /** EQ moves by words, on a channel or the master. Null when the words aren't about EQ. */
    fun eqMove(s: Song, t: String): Result? {
        val boost = Regex("\\b(boost|more|add|raise|brighten|brighter|warmer|fatter)\\b").containsMatchIn(t)
        val cut = Regex("\\b(cut|less|reduce|lower|remove|take out|scoop|darker|thinner)\\b").containsMatchIn(t)
        val master = Regex("\\b(master|whole mix|the mix|everything)\\b").containsMatchIn(t)
        val ch = if (master) -1 else channelIn(s, t) ?: if (Regex("\\b(kick|snare|hats?|clap|808)\\b").containsMatchIn(t)) CH_DRUMS else null
        val eq = if (ch == null || ch < 0) s.masterEq else s.channels[ch].eq
        val where = if (ch == null || ch < 0) "the master" else s.channels[ch].name
        fun done(e: EqSet, what: String): Result { if (ch == null || ch < 0) s.masterEq = e else s.channels[ch] = s.channels[ch].copy(eq = e); s.touch(); return Result("$what on $where") }
        val step = if (Regex("\\b(a lot|lots|way|much)\\b").containsMatchIn(t)) 6f else if (Regex("\\b(a (little|touch|bit)|slightly|tiny)\\b").containsMatchIn(t)) 1.5f else 3f
        if (Regex("\\b(flat eq|reset the eq|eq flat|clear the eq|no eq)\\b").containsMatchIn(t)) return done(EqSet(), "EQ flat")
        if (Regex("\\b(low ?cut|high ?pass|hpf|rumble|clean up the (low end|lows|bottom))\\b").containsMatchIn(t)) {
            val hz = NUM.find(t.replace(Regex("\\btrack \\d+"), ""))?.groupValues?.get(1)?.toFloatOrNull()?.coerceIn(20f, 500f) ?: 80f
            return done(eq.with(0) { it.copy(on = true, type = BandType.LowCut, hz = hz) }, "Low cut at ${hz.roundToInt()} Hz")
        }
        if (Regex("\\b(high ?cut|low ?pass|lpf)\\b").containsMatchIn(t)) {
            val hz = NUM.find(t.replace(Regex("\\btrack \\d+"), ""))?.groupValues?.get(1)?.toFloatOrNull()?.let { if (Regex("\\d\\s*k").containsMatchIn(t) && it < 30) it * 1000 else it }?.coerceIn(1000f, 20_000f) ?: 12_000f
            return done(eq.with(7) { it.copy(on = true, type = BandType.HighCut, hz = hz) }, "High cut at ${(hz / 1000).let { "%.1f".format(it) }} kHz")
        }
        if (!boost && !cut) return null
        val sign = if (cut && !boost) -1f else if (Regex("\\b(darker|thinner|cut|scoop)\\b").containsMatchIn(t) && !Regex("\\b(boost|brighter|warmer|fatter)\\b").containsMatchIn(t)) -1f else 1f
        // a frequency named: "cut 300 hz", "boost 3k"
        Regex("\\b(\\d+(?:\\.\\d+)?)\\s*(k|khz|hz|hertz)\\b").find(t)?.let { m ->
            val hz = (m.groupValues[1].toFloat() * if (m.groupValues[2].startsWith("k")) 1000f else 1f).coerceIn(20f, 20_000f)
            val i = bandNear(eq, hz)
            return done(eq.with(i) { it.copy(on = true, type = BandType.Bell, hz = hz, db = (it.db + sign * step).coerceIn(-18f, 18f), q = if (sign < 0) 2.5f else 1.2f) },
                "${if (sign > 0) "Boosted" else "Cut"} ${if (hz >= 1000) "%.1f kHz".format(hz / 1000) else "${hz.roundToInt()} Hz"}")
        }
        val (i, what) = when {
            Regex("\\b(highs|high end|top end|top|air|treble|brighter|brighten|darker|sparkle)\\b").containsMatchIn(t) -> 6 to "the highs"
            Regex("\\b(lows|low end|bottom|sub|warmer|fatter|thinner|body|thump)\\b").containsMatchIn(t) -> 1 to "the lows"
            Regex("\\b(mud|muddy|boxy|boxiness)\\b").containsMatchIn(t) -> 2 to "the mud"
            Regex("\\b(presence|clarity|bite|crisp)\\b").containsMatchIn(t) -> 5 to "presence"
            Regex("\\b(mids|middle|mid range|midrange)\\b").containsMatchIn(t) -> 3 to "the mids"
            else -> return null
        }
        val d = if (what == "the mud") -1f else sign
        return done(eq.with(i) { it.copy(on = true, db = (it.db + d * step).coerceIn(-18f, 18f)) }, "${if (d > 0) "Boosted" else "Cut"} $what")
    }

    /** "A minor", "in F sharp major", "key of Eb" → (root, minor?) */
    fun keyIn(t: String): Pair<Int, Boolean?>? {
        val m = Regex("\\b(?:key of |key to |in |key )([a-g])( sharp| flat|#|b)?(?: (minor|major|min|maj))?\\b").find(t) ?: return null
        val acc = m.groupValues[2].trim().let { when (it) { "#", "sharp" -> " sharp"; "b", "flat" -> " flat"; else -> "" } }
        val k = KEYS[m.groupValues[1] + acc] ?: KEYS[m.groupValues[1]] ?: return null
        val mode = m.groupValues[3].takeIf { it.isNotEmpty() }?.let { it.startsWith("min") }
        return k to mode
    }

    fun fmtDb(v: Float) = if (v <= -60f) "-inf dB" else (if (v > 0) "+" else "") + "%.1f dB".format(v)
}
