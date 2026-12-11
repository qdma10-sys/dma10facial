package com.exemplo.catraca

import android.content.Context
import android.os.Handler
import android.os.Looper
import com.google.firebase.auth.FirebaseAuth
import com.google.firebase.firestore.FirebaseFirestore
import com.google.firebase.firestore.ListenerRegistration
import com.google.firebase.firestore.QuerySnapshot
import com.google.firebase.firestore.SetOptions

class CloudSync(context: Context, private val store: FaceStore) {

    private val prefs = context.getSharedPreferences("cloud", Context.MODE_PRIVATE)
    private val handler = Handler(Looper.getMainLooper())
    private val auth = FirebaseAuth.getInstance()
    private val db = FirebaseFirestore.getInstance()
    private var registration: ListenerRegistration? = null
    private val ids = HashMap<String, String>()
    private val retry = Runnable { start() }

    @Volatile
    var statusText: String = "Painel: nao configurado"
        private set

    val savedEmail: String get() = prefs.getString("email", "") ?: ""
    private val savedPassword: String get() = prefs.getString("password", "") ?: ""
    private val tabletName: String get() = prefs.getString("tablet", "Tablet") ?: "Tablet"

    val configured: Boolean get() = savedEmail.isNotEmpty() && savedPassword.isNotEmpty()
    val ready: Boolean get() = auth.currentUser != null && registration != null

    fun saveCredentials(email: String, password: String, tablet: String) {
        prefs.edit()
            .putString("email", email)
            .putString("password", password)
            .putString("tablet", tablet)
            .apply()
        stop()
        auth.signOut()
        start()
    }

    fun start() {
        if (!configured) {
            statusText = "Painel: nao configurado"
            return
        }
        if (registration != null) return

        val user = auth.currentUser
        if (user != null && user.email.equals(savedEmail, ignoreCase = true)) {
            listen()
            return
        }

        statusText = "Painel: conectando..."
        auth.signInWithEmailAndPassword(savedEmail, savedPassword)
            .addOnSuccessListener { listen() }
            .addOnFailureListener { e ->
                statusText = "Painel: sem conexao (${e.message})"
                scheduleRetry()
            }
    }

    fun stop() {
        handler.removeCallbacks(retry)
        registration?.remove()
        registration = null
    }

    private fun scheduleRetry() {
        handler.removeCallbacks(retry)
        handler.postDelayed(retry, 30_000L)
    }

    private fun listen() {
        if (registration != null) return
        statusText = "Painel: conectado"
        registration = db.collection("people").addSnapshotListener { snap, err ->
            if (err != null || snap == null) {
                statusText = "Painel: erro (${err?.message})"
                registration = null
                scheduleRetry()
                return@addSnapshotListener
            }
            handleSnapshot(snap)
        }
    }

    private fun handleSnapshot(snap: QuerySnapshot) {
        val fromCache = snap.metadata.isFromCache
        if (fromCache && snap.isEmpty) return

        val cloud = LinkedHashMap<String, FloatArray>()
        val blocked = HashSet<String>()
        ids.clear()
        for (doc in snap.documents) {
            val name = doc.getString("name") ?: doc.id
            val list = doc.get("embedding") as? List<*> ?: continue
            val arr = FloatArray(list.size) { i -> (list[i] as? Number)?.toFloat() ?: 0f }
            cloud[name] = arr
            ids[name] = doc.id
            if (doc.getBoolean("blocked") == true) blocked.add(name)
        }

        if (!prefs.getBoolean("migrated", false)) {
            if (fromCache) return
            var uploaded = false
            for ((n, v) in store.all()) {
                if (!cloud.containsKey(n)) {
                    uploadPerson(n, v, store.isBlocked(n))
                    uploaded = true
                }
            }
            prefs.edit().putBoolean("migrated", true).apply()
            if (uploaded) return
        }

        store.replaceAll(cloud, blocked)
        statusText = "Painel: conectado (${cloud.size} pessoas)"
    }

    private fun docId(name: String): String = "p_" + name.replace('/', '_')

    fun uploadPerson(name: String, embedding: FloatArray, blocked: Boolean? = null) {
        if (auth.currentUser == null) return
        val data = HashMap<String, Any>()
        data["name"] = name
        data["embedding"] = embedding.map { it.toDouble() }
        data["updatedAt"] = System.currentTimeMillis()
        if (blocked != null) data["blocked"] = blocked
        val id = ids[name] ?: docId(name)
        db.collection("people").document(id).set(data, SetOptions.merge())
    }

    fun setBlocked(name: String, blocked: Boolean) {
        if (auth.currentUser == null) return
        val id = ids[name] ?: docId(name)
        db.collection("people").document(id).update("blocked", blocked)
    }

    fun uploadLog(name: String, event: String) {
        if (auth.currentUser == null) return
        val data = HashMap<String, Any>()
        data["time"] = System.currentTimeMillis()
        data["name"] = name
        data["event"] = event
        data["tablet"] = tabletName
        db.collection("logs").add(data)
    }
}
