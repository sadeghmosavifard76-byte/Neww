package com.example.live

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class LiveCallTest {

    private val allowedServerResults = setOf(
        "پاسخ داد",
        "عدم پاسخ",
        "درخواست پیگیری مجدد",
        "منجر به خرید شد",
        "نیاز به تعویض",
    )

    @Test
    fun `formatPhoneFa keeps leading zero and uses Persian digits without commas`() {
        assertEquals("۰۹۱۲ ۳۴۵ ۶۷۸۹", LiveHelpers.formatPhoneFa("09123456789"))
        assertEquals("۰۹۱۲ ۳۴۵ ۶۷۸۹", LiveHelpers.formatPhoneFa("989123456789"))
        assertEquals("۰۹۱۲ ۳۴۵ ۶۷۸۹", LiveHelpers.formatPhoneFa("+98 912 345 6789"))
        assertEquals("۰۹۱۲ ۳۴۵ ۶۷۸۹", LiveHelpers.formatPhoneFa("00989123456789"))
        assertEquals("۰۲۱ ۱۲۳۴ ۵۶۷۸", LiveHelpers.formatPhoneFa("02112345678"))
        assertEquals("۰۹۱۲۳۴", LiveHelpers.formatPhoneFa("۰۹۱۲۳۴"))
        assertFalse(LiveHelpers.formatPhoneFa("09123456789").contains(","))
    }

    @Test
    fun `formatTomanFa formats amounts with Persian separators`() {
        assertEquals("۰ تومان", LiveHelpers.formatTomanFa(0L))
        assertEquals("۱۲,۳۴۵,۰۰۰ تومان", LiveHelpers.formatTomanFa(12_345_000L))
        assertEquals("۵۰۰,۰۰۰", LiveHelpers.formatTomanFa(500_000L, includeUnit = false))
    }

    @Test
    fun `tierLabelFa maps all known tiers`() {
        assertEquals("👑 ویژه", LiveHelpers.tierLabelFa("vip"))
        assertEquals("🔁 تکراری", LiveHelpers.tierLabelFa("repeat"))
        assertEquals("🛍️ خریدار", LiveHelpers.tierLabelFa("buyer"))
        assertEquals("🎯 سرنخ", LiveHelpers.tierLabelFa("lead"))
        assertEquals("🆕 جدید", LiveHelpers.tierLabelFa("new"))
        assertEquals("🆕 جدید", LiveHelpers.tierLabelFa("unknown"))
    }

    @Test
    fun `parseEventsJson parses items and active calls accurately`() {
        val raw = """
            {
              "seq": 42,
              "items": [
                {
                  "seq": 41,
                  "type": "ringing",
                  "call": {
                    "id": "c1",
                    "phone": "989123456789",
                    "localPhone": "09123456789",
                    "direction": "inbound",
                    "state": "ringing",
                    "startedAt": 1700000000000
                  }
                },
                {
                  "seq": 42,
                  "type": "ended",
                  "call": {
                    "id": "c2",
                    "phone": "989351112233",
                    "direction": "outbound",
                    "state": "ended",
                    "durationSec": 75
                  }
                }
              ],
              "active": [
                {
                  "id": "c1",
                  "phone": "989123456789",
                  "localPhone": "09123456789",
                  "direction": "inbound",
                  "state": "ringing"
                }
              ]
            }
        """.trimIndent()

        val resp = LiveHelpers.parseEventsJson(raw)
        assertEquals(42L, resp.seq)
        assertEquals(2, resp.items.size)
        assertTrue(resp.items[0].call.isInbound)
        assertEquals("09123456789", resp.items[0].call.displayPhone)
        assertFalse(resp.items[1].call.isInbound)
        assertEquals("09351112233", resp.items[1].call.localPhone)
        assertEquals(75, resp.items[1].call.durationSec)
        assertEquals(1, resp.active.size)
    }

    @Test
    fun `syncAfterSeq resets after when server restarted`() {
        assertEquals(10L, LiveHelpers.syncAfterSeq(currentAfter = 5L, serverSeq = 10L))
        assertEquals(2L, LiveHelpers.syncAfterSeq(currentAfter = 50L, serverSeq = 2L))
        assertEquals(0L, LiveHelpers.syncAfterSeq(currentAfter = 10L, serverSeq = 0L))
    }

    @Test
    fun `parseLookupJson handles found customer and missing customer`() {
        val foundJson = """
            {
              "found": true,
              "name": "سارا رضایی",
              "phone": "989121112233",
              "localPhone": "09121112233",
              "code": "1042",
              "tier": "vip",
              "orderCount": 6,
              "totalSpent": 32500000,
              "openOrders": 1,
              "lastOrder": {
                "date": "1404/09/15",
                "product": "کیف دوشی چرم",
                "status": "packing",
                "amount": 4800000
              },
              "recentCalls": [
                { "date": "1404/09/14", "time": "11:20", "topic": "پیگیری", "result": "پاسخ داد", "summary": "توضیح ارسال" }
              ],
              "lastNote": "ارسال با تیپاکس"
            }
        """.trimIndent()

        val found = LiveHelpers.parseLookupJson(foundJson)
        assertTrue(found.found)
        assertEquals("سارا رضایی", found.name)
        assertEquals("vip", found.tier)
        assertEquals(6, found.orderCount)
        assertEquals(32_500_000L, found.totalSpent)
        assertEquals(1, found.openOrders)
        assertNotNull(found.lastOrder)
        assertEquals("کیف دوشی چرم", found.lastOrder?.product)
        assertEquals(1, found.recentCalls.size)
        assertEquals("ارسال با تیپاکس", found.lastNote)

        val missing = LiveHelpers.parseLookupJson("""{"found":false,"phone":"989120000000","lastOrder":null}""")
        assertFalse(missing.found)
        assertNull(missing.lastOrder)
        assertEquals("new", missing.tier)
    }

    @Test
    fun `mapResultToServer always produces valid server result and appends order details`() {
        LiveResultOption.entries.forEach { opt ->
            val (serverVal, _) = LiveHelpers.mapResultToServer(opt, "", "", "تست")
            assertTrue("Result $serverVal not allowed by server", serverVal in allowedServerResults)
        }

        val (orderResult, orderSummary) = LiveHelpers.mapResultToServer(
            option = LiveResultOption.ORDER_PLACED,
            product = "کمربند چرم طبیعی",
            approxAmountRaw = "۱۸۵۰۰۰۰",
            rawSummary = "رنگ قهوه‌ای",
        )
        assertEquals("منجر به خرید شد", orderResult)
        assertTrue(orderSummary.contains("کمربند چرم طبیعی"))
        assertTrue(orderSummary.contains("۱,۸۵۰,۰۰۰ تومان"))
        assertTrue(orderSummary.contains("رنگ قهوه‌ای"))

        val (refResult, refSummary) = LiveHelpers.mapResultToServer(
            option = LiveResultOption.REFERRED,
            product = "",
            approxAmountRaw = "",
            rawSummary = "ارجاع به واحد ارسال",
        )
        assertEquals("پاسخ داد", refResult)
        assertTrue(refSummary.startsWith("[ارجاع داده شد]"))
    }

    @Test
    fun `nextBackoffMs grows exponentially from 2s and caps at 30s`() {
        assertEquals(2_000L, LiveHelpers.nextBackoffMs(0))
        assertEquals(4_000L, LiveHelpers.nextBackoffMs(1))
        assertEquals(8_000L, LiveHelpers.nextBackoffMs(2))
        assertEquals(16_000L, LiveHelpers.nextBackoffMs(3))
        assertEquals(30_000L, LiveHelpers.nextBackoffMs(4))
        assertEquals(30_000L, LiveHelpers.nextBackoffMs(10))
    }

    @Test
    fun `extractPhoneFromText finds Persian and international numbers`() {
        assertEquals("09123456789", LiveHelpers.extractPhoneFromText("Incoming call from +98 912 345 6789"))
        assertEquals("09351234567", LiveHelpers.extractPhoneFromText("تماس ورودی ۰۹۳۵۱۲۳۴۵۶۷"))
        assertNull(LiveHelpers.extractPhoneFromText("Connected to SIP server"))
    }

    @Test
    fun `URL validation enforces HTTPS and matching origin`() {
        assertTrue(LiveHelpers.isValidBaseUrl("https://emperor-leather.weblines.ir"))
        assertEquals("https://emperor-leather.weblines.ir", LiveHelpers.normalizeBaseUrl("https://emperor-leather.weblines.ir/api/v1/"))
        assertFalse(LiveHelpers.isValidBaseUrl("http://emperor-leather.weblines.ir"))
        assertFalse(LiveHelpers.isValidBaseUrl("https://user:pass@emperor-leather.weblines.ir"))
        assertTrue(
            LiveHelpers.isSameOriginUrl(
                "https://emperor-leather.weblines.ir",
                "https://emperor-leather.weblines.ir/api/v1/live/events?after=0&wait=20",
            ),
        )
        assertFalse(
            LiveHelpers.isSameOriginUrl(
                "https://emperor-leather.weblines.ir",
                "https://evil.example/api/v1/live/events",
            ),
        )
    }

    @Test
    fun `buildReportJson emits expected server schema`() {
        val raw = LiveHelpers.buildReportJson(
            LiveReportPayload(
                phone = "09123456789",
                name = "علی محمدی",
                topic = "سفارش جدید",
                result = "منجر به خرید شد",
                summary = "کیف پول چرم",
                followUpDays = 3,
                direction = "inbound",
                durationSec = 95,
                callId = "call_123",
            ),
        )
        val obj = JSONObject(raw)
        assertEquals("09123456789", obj.getString("phone"))
        assertEquals("علی محمدی", obj.getString("name"))
        assertEquals("سفارش جدید", obj.getString("topic"))
        assertEquals("منجر به خرید شد", obj.getString("result"))
        assertEquals(3, obj.getInt("followUpDays"))
        assertEquals("inbound", obj.getString("direction"))
        assertEquals(95, obj.getInt("durationSec"))
        assertEquals("call_123", obj.getString("callId"))
    }

    @Test
    fun `normalizeAccountName folds Arabic variants removes ZWNJ and extra whitespace`() {
        assertEquals(
            "خانم فرشته کلاه کج",
            LiveHelpers.normalizeAccountName("  خانم\u200Cفرشته\u00A0كلاه\u064A  کج "),
        )
        assertEquals(
            "علی کریمی",
            LiveHelpers.normalizeAccountName("علي\u200E كریمی"),
        )
        assertEquals("fereshte@emperor.local", LiveHelpers.normalizeAccountName("  Fereshte@Emperor.Local "))
        assertEquals("", LiveHelpers.normalizeAccountName("   \u200C "))
    }

    @Test
    fun `shouldNotifyChat blocks self sender and checks DM recipient after normalization`() {
        val myName = "خانم فرشته کلاه کج"
        val myEmail = "fereshte@emperor.local"

        // Self message with Arabic ي/ك and ZWNJ must NEVER notify
        val selfGroup = LiveChatEvent(
            id = "m1",
            from = "خانم فرشته\u200Cكلاه كج",
            dmTo = "",
            preview = "سلام",
        )
        assertFalse(LiveHelpers.shouldNotifyChat(selfGroup, myName, myEmail))

        // Message from someone else in group channel notifies
        val otherGroup = LiveChatEvent(
            id = "m2",
            from = "مدیر کل",
            dmTo = "",
            preview = "لطفاً پیگیری شود",
        )
        assertTrue(LiveHelpers.shouldNotifyChat(otherGroup, myName, myEmail))

        // DM to me notifies
        val dmToMe = LiveChatEvent(
            id = "m3",
            from = "مدیر کل",
            dmTo = "خانم فرشته كلاه کج",
            preview = "پیام خصوصی",
        )
        assertTrue(LiveHelpers.shouldNotifyChat(dmToMe, myName, myEmail))

        // DM to another colleague must NOT notify me
        val dmToOther = LiveChatEvent(
            id = "m4",
            from = "مدیر کل",
            dmTo = "بهار حسینی",
            preview = "پیام خصوصی",
        )
        assertFalse(LiveHelpers.shouldNotifyChat(dmToOther, myName, myEmail))

        // Self DM must NOT notify
        val selfDm = LiveChatEvent(
            id = "m5",
            from = myEmail,
            dmTo = myName,
            preview = "یادداشت",
        )
        assertFalse(LiveHelpers.shouldNotifyChat(selfDm, myName, myEmail))

        // Missing active account fails closed (never notifies)
        assertFalse(LiveHelpers.shouldNotifyChat(otherGroup, "", ""))
    }

    @Test
    fun `formatPhoneNotificationLtr wraps Latin grouped digits in LTR isolate`() {
        assertEquals("\u20660919 138 3227\u2069", LiveHelpers.formatPhoneNotificationLtr("09191383227"))
        assertEquals("\u20660919 138 3227\u2069", LiveHelpers.formatPhoneNotificationLtr("+98 919 138 3227"))
        assertEquals("\u20660919 138 3227\u2069", LiveHelpers.formatPhoneNotificationLtr("۰۹۱۹۱۳۸۳۲۲۷"))
        assertEquals("\u2066021 1234 5678\u2069", LiveHelpers.formatPhoneNotificationLtr("02112345678"))
        assertEquals("—", LiveHelpers.formatPhoneNotificationLtr(""))
    }
}
