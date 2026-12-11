package ai.jarvis.phone

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.abs
import kotlin.math.tan

class MeasureMathTest {
    @Test fun distanceIsStraightLine() {
        assertEquals(0.5f, MeasureMath.distance(V3(0f, 0f, 0f), V3(0.3f, 0.4f, 0f)), 1e-6f)
    }

    @Test fun shortLengthsInInchesAndCm() {
        assertEquals("7.3 in · 18.5 cm", MeasureMath.words(0.185f))
        assertEquals("7.3 inches, 18.5 centimetres", MeasureMath.spoken(0.185f))
    }

    @Test fun longLengthsInFeetAndInchesAndMetres() {
        assertEquals("3 ft 4.5 in · 1.03 m", MeasureMath.words(1.03f))   // 40.55 in → 3 ft 4.5 in
        assertEquals("1 ft 0 in · 30.5 cm", MeasureMath.words(0.305f))
        assertEquals("3 feet 4.5 inches, 1.03 metres", MeasureMath.spoken(1.03f))
    }

    @Test fun roundingUpToAFootCarries() {
        // 23.9 in rounds to 24 in → 2 ft 0 in, never "1 ft 12 in"
        assertEquals("2 ft 0 in · 60.7 cm", MeasureMath.words(23.9f * 0.0254f))
    }

    private fun mask(w: Int, h: Int, on: (Int, Int) -> Boolean) = FloatArray(w * h) { if (on(it % w, it / w)) 1f else 0f }

    @Test fun endsOfALevelBar() {
        val m = mask(100, 40) { x, y -> x in 10..89 && y in 18..21 }
        val (a, b) = MeasureMath.ends(m, 100, 40)!!
        val xs = listOf(a.x, b.x).sorted()
        assertEquals(10f, xs[0], 0.01f); assertEquals(89f, xs[1], 0.01f)
        assertTrue(a.y in 18f..21f && b.y in 18f..21f)
    }

    @Test fun endsOfATiltedBarAreItsTips() {
        // a 3 px thick bar from (10,10) to (80,80)
        val m = mask(100, 100) { x, y -> abs(x - y) <= 1 && x in 10..80 }
        val (a, b) = MeasureMath.ends(m, 100, 100)!!
        val pts = listOf(a, b).sortedBy { it.x }
        assertEquals(10f, pts[0].x, 1.5f); assertEquals(10f, pts[0].y, 1.5f)
        assertEquals(80f, pts[1].x, 1.5f); assertEquals(80f, pts[1].y, 1.5f)
    }

    @Test fun roundTipGivesItsMiddle() {
        // a vertical pill: the tips are the centre top and centre bottom, not the corners
        val m = mask(60, 120) { x, y -> val dx = x - 30; (y in 25..95 && abs(dx) <= 10) || (dx * dx + (y - 25) * (y - 25) <= 100) || (dx * dx + (y - 95) * (y - 95) <= 100) }
        val (a, b) = MeasureMath.ends(m, 60, 120)!!
        val pts = listOf(a, b).sortedBy { it.y }
        assertEquals(30f, pts[0].x, 1.01f); assertEquals(15f, pts[0].y, 1.01f)
        assertEquals(30f, pts[1].x, 1.01f); assertEquals(105f, pts[1].y, 1.01f)
    }

    @Test fun tooLittleObjectIsNoAnswer() {
        assertNull(MeasureMath.ends(FloatArray(100 * 100), 100, 100))
        assertNull(MeasureMath.ends(mask(100, 100) { x, y -> x == 5 && y == 5 }, 100, 100))
    }

    @Test fun maskToViewScalesFromPixelCentres() {
        assertEquals(P2(5f, 15f), MeasureMath.toView(P2(0f, 1f), 10f))
    }

    @Test fun rayMeetsTheFloor() {
        val hit = MeasureMath.rayPlane(V3(0f, 1.5f, 0f), V3(0f, -1f, -1f) * (1f / 1.41421356f), V3(0f, 0f, 0f), V3(0f, 1f, 0f))!!
        assertEquals(0f, hit.y, 1e-5f); assertEquals(-1.5f, hit.z, 1e-5f)
        assertNull("looking up never meets the floor", MeasureMath.rayPlane(V3(0f, 1.5f, 0f), V3(0f, 1f, 0f), V3(0f, 0f, 0f), V3(0f, 1f, 0f)))
        assertNull("parallel", MeasureMath.rayPlane(V3(0f, 1.5f, 0f), V3(1f, 0f, 0f), V3(0f, 0f, 0f), V3(0f, 1f, 0f)))
    }

    @Test fun inverseUndoesTheMatrix() {
        val m = floatArrayOf(2f, 0f, 0f, 0f, 0f, 3f, 0f, 0f, 0f, 0f, 4f, 0f, 1f, 2f, 3f, 1f)
        val i = MeasureMath.invert(m)!!
        val id = MeasureMath.mul(m, i)
        for (k in 0 until 16) assertEquals(if (k % 5 == 0) 1f else 0f, id[k], 1e-5f)
        assertNull(MeasureMath.invert(FloatArray(16)))
    }

    // a camera at the origin looking down -z (OpenGL), 90° vertical field of view, square view
    private fun perspective(fovY: Float, aspect: Float, near: Float, far: Float): FloatArray {
        val f = 1f / tan(fovY / 2f)
        return floatArrayOf(f / aspect, 0f, 0f, 0f, 0f, f, 0f, 0f, 0f, 0f, (far + near) / (near - far), -1f, 0f, 0f, 2f * far * near / (near - far), 0f)
    }
    private val identity = floatArrayOf(1f, 0f, 0f, 0f, 0f, 1f, 0f, 0f, 0f, 0f, 1f, 0f, 0f, 0f, 0f, 1f)

    @Test fun centreOfTheScreenLooksStraightAhead() {
        val (o, d) = MeasureMath.screenRay(500f, 500f, 1000, 1000, identity, perspective(Math.PI.toFloat() / 2f, 1f, 0.1f, 100f))!!
        assertEquals(0f, d.x, 1e-4f); assertEquals(0f, d.y, 1e-4f); assertEquals(-1f, d.z, 1e-4f)
        assertEquals(-0.1f, o.z, 1e-4f)
    }

    @Test fun topEdgeIsFortyFiveDegreesUp() {
        val (_, d) = MeasureMath.screenRay(500f, 0f, 1000, 1000, identity, perspective(Math.PI.toFloat() / 2f, 1f, 0.1f, 100f))!!
        assertEquals(0f, d.x, 1e-4f); assertEquals(d.y, -d.z, 1e-4f); assertTrue(d.y > 0f)
    }

    @Test fun twoScreenPointsOnAFloorGiveTheirTrueDistance() {
        // camera 1 m above the floor looking straight down: view = rotate -90° about x, then move up
        // world→view: a point (x, y, z) in the world is at (x, -z, y - 1)... built here as the matrix
        val view = floatArrayOf(1f, 0f, 0f, 0f, 0f, 0f, 1f, 0f, 0f, -1f, 0f, 0f, 0f, 0f, -1f, 1f)
        val proj = perspective(Math.PI.toFloat() / 2f, 1f, 0.1f, 100f)
        // at 1 m with a 90° view, the 1000 px screen spans 2 m of floor: 250 px apart = 0.5 m
        val ra = MeasureMath.screenRay(375f, 500f, 1000, 1000, view, proj)!!
        val rb = MeasureMath.screenRay(625f, 500f, 1000, 1000, view, proj)!!
        val a = MeasureMath.rayPlane(ra.first, ra.second, V3(0f, 0f, 0f), V3(0f, 1f, 0f))
        val b = MeasureMath.rayPlane(rb.first, rb.second, V3(0f, 0f, 0f), V3(0f, 1f, 0f))
        assertNotNull(a); assertNotNull(b)
        assertEquals(0.5f, MeasureMath.distance(a!!, b!!), 1e-3f)
    }

    @Test fun onlySurfaceAndDepthHitsCountAsSure() {
        assertTrue(MeasureMath.sure(MeasureMath.Hit.Surface, MeasureMath.Hit.Depth))
        assertFalse(MeasureMath.sure(MeasureMath.Hit.Surface, MeasureMath.Hit.Extended))
        assertFalse(MeasureMath.sure(MeasureMath.Hit.Point, MeasureMath.Hit.Depth))
    }

    // camera 1 m above the floor looking straight down (see twoScreenPointsOnAFloorGiveTheirTrueDistance)
    private val down = floatArrayOf(1f, 0f, 0f, 0f, 0f, 0f, 1f, 0f, 0f, -1f, 0f, 0f, 0f, 0f, -1f, 1f)

    @Test fun depthIsDistanceAlongTheView() {
        assertEquals(1f, MeasureMath.depth(down, V3(0.3f, 0f, 0.2f)), 1e-5f)
        assertEquals(0.4f, MeasureMath.depth(down, V3(0f, 0.6f, 0f)), 1e-5f)
    }

    @Test fun cameraPositionAndFacing() {
        val (pos, f) = MeasureMath.camera(down)!!
        assertEquals(1f, pos.y, 1e-5f); assertEquals(0f, pos.x, 1e-5f); assertEquals(0f, pos.z, 1e-5f)
        assertEquals(-1f, f.y, 1e-5f)
    }

    @Test fun objectDepthIgnoresStrays() {
        // the can at 0.4 m, two readings slipped onto the wall at 3 m
        val d = MeasureMath.objectDepth(listOf(0.41f, 0.39f, 0.40f, 3.1f, 0.42f, 0.40f, 2.9f, 0.38f, 0.41f))!!
        assertEquals(0.40f, d.meters, 0.011f)
        assertNull(MeasureMath.objectDepth(listOf(0.4f, 0.4f)))
        assertTrue(MeasureMath.objectDepth(listOf(0.40f, 0.41f, 0.39f, 0.40f, 0.42f))!!.steady)
    }

    @Test fun endsOnTheWallBehindDontAgree() {
        assertTrue(MeasureMath.endsAgree(0.42f, 0.38f, 0.40f))
        assertFalse(MeasureMath.endsAgree(0.42f, 3.3f, 0.40f))
    }

    @Test fun aCanHeldUpIsMeasuredOnItsFacingPlane() {
        // a 20 cm can held 0.5 m in front of a camera looking down -z: its ends sit on the plane z = -0.5
        val proj = perspective(Math.PI.toFloat() / 2f, 1f, 0.1f, 100f)
        val (pos, f) = MeasureMath.camera(identity)!!
        val onPlane = pos + f * 0.5f
        // at 0.5 m a 90° view spans 1 m over 1000 px: 20 cm is 200 px
        val ra = MeasureMath.screenRay(500f, 400f, 1000, 1000, identity, proj)!!
        val rb = MeasureMath.screenRay(500f, 600f, 1000, 1000, identity, proj)!!
        val a = MeasureMath.rayPlane(ra.first, ra.second, onPlane, f)!!
        val b = MeasureMath.rayPlane(rb.first, rb.second, onPlane, f)!!
        assertEquals(0.20f, MeasureMath.distance(a, b), 1e-3f)
    }

    @Test fun cutOutRunningOffTheFrameIsNotTrusted() {
        // the log from the phone: ends at the very bottom and top of a 360x780 cut-out
        assertFalse(MeasureMath.plausible(P2(95f, 779f), P2(97f, 0f), 360, 780))
        assertFalse(MeasureMath.plausible(P2(0f, 300f), P2(200f, 400f), 360, 780))
        assertTrue(MeasureMath.plausible(P2(150f, 250f), P2(160f, 520f), 360, 780))
    }

    @Test fun cardGivesTheLengthByRatio() {
        // the card's 85.6 mm edge spans 300 px; the object spans 543 px → 155 mm (6.1 in)
        val m = MeasureMath.byCard(P2(100f, 200f), P2(100f, 743f), P2(400f, 300f), P2(400f, 600f))!!
        assertEquals(0.1549f, m, 0.0005f)
        assertEquals("6.1 in · 15.5 cm", MeasureMath.words(m))
        assertNull("a card line a few pixels long can't be trusted", MeasureMath.byCard(P2(0f, 0f), P2(100f, 0f), P2(0f, 0f), P2(10f, 0f)))
    }

    @Test fun affineMapsViewToPicture() {
        // a portrait view mapped onto a landscape picture turned 90°: x→y, y→1-x
        val t = MeasureMath.affine(P2(0f, 1f), P2(0f, 0f), P2(1f, 1f), 1000, 2000)
        val q = MeasureMath.apply(t, P2(500f, 1000f))
        assertEquals(0.5f, q.x, 1e-5f); assertEquals(0.5f, q.y, 1e-5f)
        val r = MeasureMath.apply(t, P2(1000f, 0f))
        assertEquals(0f, r.x, 1e-5f); assertEquals(0f, r.y, 1e-5f)
    }

    @Test fun impossibleDepthsAreDropped() {
        assertNull(MeasureMath.objectDepth(listOf(30.85f, 30.86f, 30.87f, 48.4f, 49.3f)))
    }

    @Test fun rulerUsesTheRealDensity() {
        assertEquals(416f, RulerMath.ppi(416f, 450f, 1f), 1e-3f)
        assertEquals(450f, RulerMath.ppi(160f, 450f, 1f), 1e-3f)   // a wrong ydpi falls back to the bucket
        assertEquals(0.0254f, RulerMath.toMeters(416f, 416f), 1e-6f)
        // 6.1 in on a 416 ppi screen is 2537.6 px
        assertEquals("6.1 in · 15.5 cm", MeasureMath.words(RulerMath.toMeters(2537.6f, 416f)))
    }

    @Test fun cardCheckNudgesStayInBounds() {
        var s = 1f
        repeat(200) { s = RulerMath.nudge(s, true) }
        assertEquals(1.15f, s, 1e-6f)
        assertTrue(RulerMath.nudge(1f, false) < 1f)
    }
}
