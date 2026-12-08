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
    }
}
