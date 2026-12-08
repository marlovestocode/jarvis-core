package ai.jarvis.phone

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AgentTest {
    private val held = JSONObject("""{
        "id":"ab12cd","title":"Plan my Saturday","status":"planned","hold":true,"updated":5,
        "steps":[
          {"id":"s1","label":"Check Saturday's weather","tool":"get_weather","status":"pending","acts":false,"asked":false,"result":"","ok":null},
          {"id":"s2","label":"","tool":"web_search","status":"pending","acts":false,"result":""},
          {"id":"s3","label":"  Add   snacks to Grocery ","tool":"list_add","status":"pending","acts":true,"result":""}
        ],
        "needs":"plan","question":"ignored unless a step waits"
    }""")

    @Test fun readsAHeldPlanAsAChecklist() {
        val t = AgentTask.parse(held)!!
        assertEquals("Plan my Saturday", t.title)
        assertEquals("plan", t.needs)
        assertNull(t.question)   // only a waiting step carries a question
        assertEquals(listOf("Check Saturday's weather", "Searching the web", "Add snacks to Grocery"), t.steps.map { it.label })
        assertTrue(t.acting)
        assertEquals(0, t.done)
        assertNull(Agent.pollMs(t))   // a held plan waits for the owner: nothing to poll
        assertEquals("Waiting for your OK", Agent.statusWord(t.status, t.hold))
    }

    @Test fun aWaitingQuestionAndARunningTask() {
        val q = AgentTask.parse(JSONObject("""{"id":"zz99","title":"Close apps","status":"awaiting_confirm","steps":[{"id":"s1","tool":"close_app","status":"pending","acts":true,"asked":true}],"needs":"step","question":"Close Chrome"}"""))!!
        assertEquals("Close Chrome", q.question)
        assertEquals(5000L, Agent.pollMs(q))
        val r = AgentTask.parse(JSONObject("""{"id":"zz99","title":"x","status":"running","steps":[{"id":"s1","tool":"get_time","status":"done","acts":false,"result":"9 AM","ok":true},{"id":"s2","tool":"get_time","status":"running","acts":false}],"needs":null}"""))!!
        assertNull(r.needs)
        assertEquals(1, r.done)
        assertFalse(r.acting)
        assertEquals(2000L, Agent.pollMs(r))
    }

    @Test fun refusesBadIdsAndUnknownNeeds() {
        assertNull(AgentTask.parse(JSONObject("""{"id":"../x","steps":[]}""")))
        assertNull(AgentTask.parse(null))
        assertNull(AgentTask.parse(JSONObject("""{"id":"abcd","status":"done","steps":[],"needs":"delete-everything"}"""))!!.needs)
        // a step with no acts flag is treated as one that changes something
        assertTrue(AgentTask.parse(JSONObject("""{"id":"abcd","status":"planned","hold":true,"steps":[{"id":"s1","tool":"mystery","status":"pending"}]}"""))!!.acting)
    }

    @Test fun theLeadTaskIsTheNewestThatStillNeedsSomething() {
        val list = AgentSummary.parse(JSONObject("""{"tasks":[
            {"id":"aaaa","title":"Old done","status":"done","done":2,"total":2},
            {"id":"bbbb","title":"Waiting","status":"planned","hold":true,"done":0,"total":3},
            {"id":"BAD!","title":"x","status":"done"}
        ]}"""))
        assertEquals(listOf("aaaa", "bbbb"), list.map { it.id })
        assertEquals("bbbb", Agent.lead(list)?.id)
        assertEquals("aaaa", Agent.lead(list.take(1))?.id)
        assertNull(Agent.lead(emptyList()))
        // a task waiting on this phone leads, even under a newer held plan
        val asks = AgentSummary.parse(JSONObject("""{"tasks":[{"id":"cccc","title":"New plan","status":"planned","hold":true},{"id":"dddd","title":"Bank","status":"awaiting_phone"}]}"""))
        assertEquals("dddd", Agent.lead(asks)?.id)
    }

    private val asking = JSONObject("""{
        "id":"ab12cd","title":"Log in to the bank","status":"awaiting_phone","hold":false,"updated":9,
        "steps":[
          {"id":"s1","label":"Open the bank","tool":"open_site","status":"done","acts":true,"result":"ok","ok":true},
          {"id":"s2","label":"Get the code","tool":"phone_ask","status":"pending","acts":false,"result":""},
          {"id":"s3","label":"Type the code","tool":"type_code","status":"pending","acts":true,"result":""}
        ],
        "needs":"phone","question":null,
        "request":{"step":"s2","kind":"code","why":"  The bank   texted a code ","from":"BANK","of":"ignored for a code","expires":600000}
    }""")

    @Test fun readsAPhoneRequest() {
        val t = AgentTask.parse(asking)!!
        assertEquals("phone", t.needs)
        val r = t.request!!
        assertEquals("s2", r.step)
        assertEquals("code", r.kind)
        assertEquals("The bank texted a code", r.why)
        assertEquals("BANK", r.from)
        assertNull(r.of)
        assertEquals(600000L, r.expires)
        assertEquals("Needs your phone", Agent.statusWord(t.status, t.hold))
        assertEquals(15000L, Agent.pollMs(t))
        assertEquals("The code texted to you by BANK", Agent.askWords(r))
        assertEquals("Send code", Agent.sendWord(r.kind))
        assertEquals("Type the code", Agent.nextLabel(t, "s2"))
        assertEquals("", Agent.nextLabel(t, "s3"))
    }

    @Test fun aBadRequestIsNotAPhoneRequest() {
        val bad = JSONObject(asking.toString()).put("request", JSONObject().put("step", "../x").put("kind", "code"))
        val t = AgentTask.parse(bad)!!
        assertNull(t.request)
        assertNull(t.needs)
        val unknown = JSONObject(asking.toString()).put("request", JSONObject().put("step", "s2").put("kind", "contacts"))
        assertNull(AgentTask.parse(unknown)!!.request)
        // a request is only read when the PC says the task needs the phone
        assertNull(AgentTask.parse(JSONObject(asking.toString()).put("needs", "resume"))!!.request)
    }

    @Test fun theFingerprintSignsExactlyWhatIsSent() {
        // the same strings the PC builds (server.js answerTask), checked against node's sha256
        assertEquals("task:ab12cd:s2:phone:c38575985cb8ba5e", Agent.phoneAction("ab12cd", "s2", "code", "123456"))
        assertEquals("task:ab12cd:s1:phone:6ea3f5d0a60f66ec", Agent.phoneAction("ab12cd", "s1", "location", Agent.coord(32.451234) + "," + Agent.coord(-99.7)))
        assertEquals("task:ab12cd:s3:phone:2689367b205c16ce", Agent.phoneAction("ab12cd", "s3", "ok", ""))
        val img = byteArrayOf(0xff.toByte(), 0xd8.toByte(), 0xff.toByte(), 0x00, 0x80.toByte())
        assertEquals("95124722385b27170ce5cfa520c7b2e6f7a3c9ec3683ee854618a5f85e494ab1", Agent.sha256Hex(img))
        assertEquals("task:ab12cd:s1:phone:8bc0cf8bb5405dab", Agent.phoneAction("ab12cd", "s1", "photo", Agent.sha256Hex(img)))
        assertEquals("-99.700000", Agent.coord(-99.7))
        assertEquals("0.000000", Agent.coord(-0.0000001))
        assertEquals("32.451234", Agent.coord(32.4512341))
    }

    @Test fun pullsTheCodeOutOfAText() {
        val g = SmsCode.extract("Your Example Bank verification code is 482913. It expires in 10 minutes. Call 1-800-555-1234 if this wasn't you.")
        assertEquals("482913", g.best)
        assertEquals(listOf("1234"), g.others)
        assertEquals("123456", SmsCode.extract("Your login code: 123 456").best)
        assertEquals("7731", SmsCode.extract("7731").best)
        // no code word: the first number, the rest offered
        val n = SmsCode.extract("Use 2468 or 135790 to sign in")
        assertEquals("2468", n.best)
        assertEquals(listOf("135790"), n.others)
        assertNull(SmsCode.extract("Hi, see you at 5").best)
        assertEquals("AB-12", SmsCode.typed(" AB-12 "))
        assertEquals("123456", SmsCode.typed("123 456"))
        assertNull(SmsCode.typed("12"))
        assertNull(SmsCode.typed("12345678901"))
        assertEquals("+15551234567", Agent.senderNumber("+1 555-123-4567"))
        assertNull(Agent.senderNumber("BANK"))
        assertNull(Agent.senderNumber(null))
    }

    @Test fun theCountdownAndTheBackgroundAlert() {
        assertEquals("Expired", Agent.leftWords(0))
        assertEquals("40 s left", Agent.leftWords(40_000))
        assertEquals("Under a minute left", Agent.leftWords(40_000, motion = false))
        assertEquals("8 min left", Agent.leftWords(7 * 60_000 + 1))
        assertTrue(Agent.phoneAlert(1, 0, foreground = false))
        assertFalse(Agent.phoneAlert(1, 0, foreground = true))
        assertFalse(Agent.phoneAlert(1, 1, foreground = false))
    }
}
