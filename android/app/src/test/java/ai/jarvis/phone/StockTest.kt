package ai.jarvis.phone

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class StockTest {
    // the shape glance.js buildGlance sends (test/stockman-glance.test.js)
    private val sample = JSONObject("""{
        "at": 1763582400000, "engine": "running", "market": {"open": true, "text": "open, closes in 1h 0m"}, "status": "ok", "issues": [],
        "sandbox": {"mode": "live", "killedReason": null, "equity": 100282, "equityDay": "2026-11-18",
            "day": {"pct": 0.46, "spy": -0.3}, "since": {"pct": 1.2, "spy": 0.5, "from": "2026-11-17"},
            "positions": 11, "holding": ["AAA","BBB","CCC","DDD","EEE","FFF","GGG","HHH"],
            "plan": {"day": "2026-11-19", "orders": 3, "state": "sent", "sent": 3, "failed": 1, "refused": 0}},
        "curve": [{"day": "2026-11-16", "a": 0, "s": 0}, {"day": "2026-11-17", "a": 1, "s": 2}, {"day": "bad", "a": null, "s": 1}]
    }""")

    @Test fun parsesTheGlance() {
        val g = StockGlance.parse(sample)!!
        assertEquals("ok", g.status); assertEquals("live", g.mode); assertEquals(100282L, g.equity)
        assertEquals(0.46, g.dayPct!!, 1e-9); assertEquals(-0.3, g.daySpy!!, 1e-9)
        assertEquals(11, g.positions); assertEquals(8, g.holding.size)
        assertEquals(2, g.curve.size)   // the point without a number is dropped
        assertEquals(StockPlan("2026-11-19", 3, "sent", 3, 1, 0), g.plan)
        assertNull(StockGlance.parse(JSONObject()))
    }

    @Test fun saysItInWords() {
        val g = StockGlance.parse(sample)!!
        assertEquals("OK", StockWords.status(g))
        assertEquals("Today +0.46% vs SPY -0.30%", StockWords.today(g))
        assertEquals("Since Nov 17 +1.20% vs SPY +0.50%", StockWords.sinceLine(g))
        assertEquals("11 positions · AAA, BBB, CCC, DDD, EEE, FFF, GGG, HHH +3", StockWords.positions(g))
        assertEquals("Plan for Nov 19: 3 orders · sent 3, 1 failed", StockWords.plan(g.plan))
        assertEquals("Pause orders", StockWords.switchLabel(g))
        assertEquals("$100,282 · +0.46% today", StockWords.widgetLine(g.equity, g.dayPct))
        assertEquals("No numbers yet", StockWords.widgetLine(null, null))
    }

    @Test fun killedAndOff() {
        val killed = StockGlance.parse(JSONObject(sample.toString()).apply { put("status", "attention"); getJSONObject("sandbox").put("mode", "killed").put("killedReason", "paused by the owner") })!!
        assertTrue(killed.killed); assertEquals("Paused", StockWords.status(killed)); assertEquals("Resume orders", StockWords.switchLabel(killed))
        assertEquals("Kill switch on: no paper orders go out", StockWords.mode(killed))
        val off = StockGlance.parse(JSONObject("""{"status": "off", "engine": "stopped", "issues": ["StockMan engine is stopped"], "sandbox": null, "curve": []}"""))!!
        assertEquals("Off", StockWords.status(off)); assertNull(off.mode); assertEquals("Engine stopped", StockWords.mode(off)); assertNull(StockWords.today(off))
        assertEquals(listOf("StockMan engine is stopped"), off.issues)
    }

    @Test fun percentsAndDays() {
        assertEquals("+0.00%", StockGlance.pct(-0.001)); assertEquals("-1.25%", StockGlance.pct(-1.25)); assertEquals("n/a", StockGlance.pct(null))
        assertEquals("Dec 8", StockWords.shortDay("2026-12-08")); assertEquals("x", StockWords.shortDay("x"))
        assertEquals("Plan for Dec 9: 1 order · waiting for the open · 2 refused", StockWords.plan(StockPlan("2026-12-09", 1, "waiting", null, null, 2)))
    }

    @Test fun widgetFeedCarriesStockForTheOwnerOnly() {
        val owner = WidgetFeed.parse(JSONObject("""{"at": 1, "stockman": {"status": "attention", "mode": "killed", "equity": 100282, "day": {"pct": -0.5, "spy": 0.2}, "positions": 4, "open": true, "issues": 1, "at": 1}}"""), null, true)
        assertEquals(WidgetFeed.Stock("attention", "killed", 100282L, -0.5, 0.2, 4, true, 1), owner.stock)
        // a resident's widget read has stockman: null
        assertNull(WidgetFeed.parse(JSONObject("""{"at": 1, "stockman": null}"""), null, true).stock)
    }
}
