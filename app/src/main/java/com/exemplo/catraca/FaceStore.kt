package com.exemplo.catraca

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

class FaceStore(context: Context) {

    private val prefs = context.getSharedPreferences("faces", Context.MODE_PRIVATE)

    private fun readJson(): JSONObject =
        JSONObject(prefs.getString("data", "{}") ?: "{}")

    private fun writeJson(json: JSONObject) {
        prefs.edit().putString("data", json.toString()).apply()
    }

    private fun blockedSet(): MutableSet<String> =
        HashSet(prefs.getStringSet("blocked", emptySet()) ?: emptySet())

    fun all(): Map<String, FloatArray> {
        val json = readJson()
        val out = LinkedHashMap<String, FloatArray>()
        for (key in json.keys()) {
            val arr = json.getJSONArray(key)
            out[key] = FloatArray(arr.length()) { arr.getDouble(it).toFloat() }
        }
        return out
    }

    fun names(): List<String> {
        val list = ArrayList<String>()
        for (key in readJson().keys()) list.add(key)
        list.sortWith(String.CASE_INSENSITIVE_ORDER)
        return list
    }

    fun exists(name: String): Boolean = readJson().has(name)

    fun save(name: String, embedding: FloatArray) {
        val json = readJson()
        json.put(name, JSONArray(embedding.toList()))
        writeJson(json)
    }

    fun delete(name: String) {
        val json = readJson()
        json.remove(name)
        writeJson(json)
        setBlocked(name, false)
    }

    fun rename(oldName: String, newName: String): Boolean {
        val json = readJson()
        if (!json.has(oldName) || json.has(newName)) return false
        val value = json.get(oldName)
        json.remove(oldName)
        json.put(newName, value)
        writeJson(json)
        val wasBlocked = isBlocked(oldName)
        setBlocked(oldName, false)
        if (wasBlocked) setBlocked(newName, true)
        return true
    }

    fun isBlocked(name: String): Boolean = blockedSet().contains(name)

    fun setBlocked(name: String, blocked: Boolean) {
        val set = blockedSet()
        if (blocked) set.add(name) else set.remove(name)
        prefs.edit().putStringSet("blocked", set).apply()
    }

    fun replaceAll(people: Map<String, FloatArray>, blocked: Set<String>) {
        val json = JSONObject()
        for ((name, vec) in people) {
            json.put(name, JSONArray(vec.toList()))
        }
        prefs.edit()
            .putString("data", json.toString())
            .putStringSet("blocked", HashSet(blocked))
            .apply()
    }

    fun clear() {
        prefs.edit().remove("data").remove("blocked").apply()
    }

    fun pin(): String = prefs.getString("pin", "1234") ?: "1234"

    fun setPin(newPin: String) {
        prefs.edit().putString("pin", newPin).apply()
    }
}
