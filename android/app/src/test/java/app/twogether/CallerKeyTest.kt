package app.twogether

import org.junit.Assert.assertEquals
import org.junit.Test

/** Incoming-call pushes name the caller "caller": FCM rejects the data key "from". */
class CallerKeyTest {
    @Test
    fun readsCallerKey() {
        val p = parsePush(mapOf("type" to "incoming", "id" to "id1", "caller" to "ladan", "video" to "1", "server" to "https://h"))
        assertEquals(Incoming(id = "id1", from = "ladan", video = true, server = "https://h"), p)
    }

    @Test
    fun readsName() {
        val base = mapOf("type" to "incoming", "id" to "id1", "caller" to "ladan", "video" to "0", "server" to "https://h")
        val named = parsePush(base + ("name" to " Ladan R. ")) as Incoming
        assertEquals("Ladan R." to "Ladan R.", named.name to named.shown)
        assertEquals("ladan", (parsePush(base + ("name" to "")) as Incoming).shown)
        assertEquals("older servers send no name", "ladan", (parsePush(base) as Incoming).shown)
    }

    @Test
    fun readsAvatarVersion() {
        val base = mapOf("type" to "incoming", "id" to "id1", "caller" to "ladan", "video" to "0", "server" to "https://h")
        assertEquals(1765615200123L, (parsePush(base + ("avatar" to "1765615200123")) as Incoming).avatar)
        assertEquals("no picture", 0L, (parsePush(base + ("avatar" to "0")) as Incoming).avatar)
        assertEquals("older servers", 0L, (parsePush(base) as Incoming).avatar)
        assertEquals("garbage", 0L, (parsePush(base + ("avatar" to "x")) as Incoming).avatar)
    }
}
