package com.exemplo.catraca

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

class FaceStore(context: Context) {

    private val prefs = context.getSharedPreferences("faces", Context.MODE_PRIVATE)

    fun all(): Map<String, FloatArray> {
        val json = JSONObject(prefs.getString("data", "{}") ?: "{}")
        val out = LinkedHashMap<String, FloatArray>()
        for (key in json.keys()) {
            val arr = json.getJSONArray(key)
            out[key] = FloatArray(arr.length()) { arr.getDouble(it).toFloat() }
        }
        return out
    }

    fun save(name: String, embedding: FloatArray) {
        val json = JSONObject(prefs.getString("data", "{}") ?: "{}")
        json.put(name, JSONArray(embedding.toList()))
        prefs.edit().putString("data", json.toString()).apply()
    }

    fun clear() {
        prefs.edit().remove("data").apply()
    }
}
