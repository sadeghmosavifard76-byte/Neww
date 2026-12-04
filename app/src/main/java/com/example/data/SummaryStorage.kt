package com.example.data

import android.content.Context
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import com.example.model.BuyingVerdict
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map
import org.json.JSONArray
import org.json.JSONObject

private val Context.charmYarDataStore by preferencesDataStore(name = "charmyarmaster_prefs")

class SummaryStorage(private val context: Context) {

    private val lastVerdictKey = stringPreferencesKey("last_buying_verdict_json")

    val savedVerdictFlow: Flow<BuyingVerdict?> = context.charmYarDataStore.data.map { prefs ->
        val raw = prefs[lastVerdictKey] ?: return@map null
        runCatching { decodeVerdict(raw) }.getOrNull()
    }

    suspend fun saveVerdict(verdict: BuyingVerdict) {
        context.charmYarDataStore.edit { prefs ->
            prefs[lastVerdictKey] = encodeVerdict(verdict)
        }
    }

    private fun encodeVerdict(v: BuyingVerdict): String {
        val json = JSONObject().apply {
            put("title", v.title)
            put("customerProfileSummary", v.customerProfileSummary)
            put("recommendedCategory", v.recommendedCategory)
            put("recommendedLeatherType", v.recommendedLeatherType)
            put("leatherReasoning", v.leatherReasoning)
            put("recommendedSoleType", v.recommendedSoleType)
            put("soleReasoning", v.soleReasoning)
            put("colorAndStylingGuide", v.colorAndStylingGuide)
            put("usageAndSeasonTips", v.usageAndSeasonTips)
            put("sizingAndFitAdvice", v.sizingAndFitAdvice)
            put("careAndMaintenance", v.careAndMaintenance)
            put("whatToAvoid", v.whatToAvoid)
            put("buyingChecklist", JSONArray(v.buyingChecklist))
            put("finalVerdictNote", v.finalVerdictNote)
        }
        return json.toString()
    }

    private fun decodeVerdict(raw: String): BuyingVerdict {
        val json = JSONObject(raw)
        val checklistArr = json.optJSONArray("buyingChecklist") ?: JSONArray()
        val checklist = (0 until checklistArr.length()).map { checklistArr.getString(it) }
        return BuyingVerdict(
            title = json.optString("title"),
            customerProfileSummary = json.optString("customerProfileSummary"),
            recommendedCategory = json.optString("recommendedCategory"),
            recommendedLeatherType = json.optString("recommendedLeatherType"),
            leatherReasoning = json.optString("leatherReasoning"),
            recommendedSoleType = json.optString("recommendedSoleType"),
            soleReasoning = json.optString("soleReasoning"),
            colorAndStylingGuide = json.optString("colorAndStylingGuide"),
            usageAndSeasonTips = json.optString("usageAndSeasonTips"),
            sizingAndFitAdvice = json.optString("sizingAndFitAdvice"),
            careAndMaintenance = json.optString("careAndMaintenance"),
            whatToAvoid = json.optString("whatToAvoid"),
            buyingChecklist = checklist,
            finalVerdictNote = json.optString("finalVerdictNote")
        )
    }
}
