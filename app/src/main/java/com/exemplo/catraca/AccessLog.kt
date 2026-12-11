package com.exemplo.catraca

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

class AccessLog(context: Context) {

    data class Entry(val time: Long, val name: String, val event: String)

    private val prefs = context.getSharedPreferences("access_log", Context.MODE_PRIVATE)

    private fun read(): MutableList<Entry> {
        val out = ArrayList<Entry>()
        val arr = JSONArray(prefs.getString("entries", "[]") ?: "[]")
        for (i in 0 until arr.length()) {
            val o = arr.getJSONObject(i)
            out.add(Entry(o.getLong("t"), o.getString("n"), o.getString("e")))
        }
        return out
    }

    private fun write(list: List<Entry>) {
        val arr = JSONArray()
        for (e in list) {
            val o = JSONObject()
            o.put("t", e.time)
            o.put("n", e.name)
            o.put("e", e.event)
            arr.put(o)
        }
        prefs.edit().putString("entries", arr.toString()).apply()
    }

    fun add(name: String, event: String) {
        val list = read()
        list.add(Entry(System.currentTimeMillis(), name, event))
        write(list.takeLast(2000))
    }

    fun recent(limit: Int): List<Entry> = read().reversed().take(limit)

    fun purge(days: Int) {
        val cutoff = System.currentTimeMillis() - days * 86_400_000L
        write(read().filter { it.time >= cutoff })
    }
}
