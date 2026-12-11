package com.exemplo.catraca

import android.Manifest
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.RectF
import android.os.Bundle
import android.os.SystemClock
import android.text.InputType
import android.view.WindowManager
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.mlkit.vision.MlKitAnalyzer
import androidx.camera.view.CameraController
import androidx.camera.view.LifecycleCameraController
import androidx.camera.view.PreviewView
import androidx.core.content.ContextCompat
import com.google.mlkit.vision.face.Face
import com.google.mlkit.vision.face.FaceDetection
import com.google.mlkit.vision.face.FaceDetector
import com.google.mlkit.vision.face.FaceDetectorOptions
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

class MainActivity : AppCompatActivity() {

    companion object {
        const val MODEL_FILE = "facenet_int_quantized.tflite"
        const val THRESHOLD = 0.70f
        const val SAMPLES = 5
        const val BLINK_WINDOW_MS = 4000L
        const val RETENTION_DAYS = 90
        const val COLOR_NEUTRAL = "#99000000"
        const val COLOR_GREEN = "#CC1B7F3B"
        const val COLOR_RED = "#CCB3261E"
        const val COLOR_BLUE = "#CC1F4E9E"
    }

    private lateinit var previewView: PreviewView
    private lateinit var overlay: FaceOverlayView
    private lateinit var statusText: TextView
    private lateinit var detector: FaceDetector
    private lateinit var cameraController: LifecycleCameraController
    private lateinit var store: FaceStore
    private lateinit var log: AccessLog
    private lateinit var sync: CloudSync
    private var embedder: FaceEmbedder? = null

    private val analysisExecutor: ExecutorService = Executors.newSingleThreadExecutor()
    private val modelExecutor: ExecutorService = Executors.newSingleThreadExecutor()

    @Volatile private var busy = false
    private var lastRun = 0L
    private var registeringName: String? = null
    private val samples = mutableListOf<FloatArray>()

    private var eyesClosed = false
    private var blinkAt = 0L
    private val lastLogAt = HashMap<String, Long>()

    private val permissionLauncher =
        registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
            if (granted) {
                startCamera()
            } else {
                Toast.makeText(this, "Permissao da camera negada", Toast.LENGTH_LONG).show()
            }
        }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)

        previewView = findViewById(R.id.previewView)
        overlay = findViewById(R.id.overlay)
        statusText = findViewById(R.id.statusText)
        store = FaceStore(this)
        log = AccessLog(this)
        log.purge(RETENTION_DAYS)
        sync = CloudSync(this, store)
        sync.start()

        findViewById<Button>(R.id.btnAdmin).setOnClickListener { askPin() }

        val hasPermission = ContextCompat.checkSelfPermission(
            this, Manifest.permission.CAMERA
        ) == PackageManager.PERMISSION_GRANTED

        if (hasPermission) {
            startCamera()
        } else {
            permissionLauncher.launch(Manifest.permission.CAMERA)
        }
    }

    private fun startCamera() {
        try {
            embedder = FaceEmbedder(this, MODEL_FILE)
        } catch (e: Exception) {
            showStatus("Erro: ${e.javaClass.simpleName} ${e.message}", COLOR_RED)
        }

        val options = FaceDetectorOptions.Builder()
            .setPerformanceMode(FaceDetectorOptions.PERFORMANCE_MODE_FAST)
            .setClassificationMode(FaceDetectorOptions.CLASSIFICATION_MODE_ALL)
            .setMinFaceSize(0.15f)
            .build()
        detector = FaceDetection.getClient(options)

        cameraController = LifecycleCameraController(this)
        val hasFront = packageManager.hasSystemFeature(PackageManager.FEATURE_CAMERA_FRONT)
        cameraController.cameraSelector = if (hasFront) {
            CameraSelector.DEFAULT_FRONT_CAMERA
        } else {
            CameraSelector.DEFAULT_BACK_CAMERA
        }
        cameraController.setEnabledUseCases(CameraController.IMAGE_ANALYSIS)

        cameraController.setImageAnalysisAnalyzer(
            analysisExecutor,
            MlKitAnalyzer(
                listOf(detector),
                ImageAnalysis.COORDINATE_SYSTEM_VIEW_REFERENCED,
                ContextCompat.getMainExecutor(this)
            ) { result ->
                val faces = result?.getValue(detector).orEmpty()
                overlay.setBoxes(faces.map { RectF(it.boundingBox) })
                onFaces(faces)
            }
        )

        cameraController.bindToLifecycle(this)
        previewView.controller = cameraController
    }

    private fun trackBlink(face: Face) {
        val l = face.leftEyeOpenProbability
        val r = face.rightEyeOpenProbability
        if (l == null || r == null) return
        if (l < 0.3f && r < 0.3f) {
            eyesClosed = true
        } else if (l > 0.6f && r > 0.6f && eyesClosed) {
            eyesClosed = false
            blinkAt = SystemClock.elapsedRealtime()
        }
    }

    private fun onFaces(faces: List<Face>) {
        val model = embedder ?: return

        if (faces.isEmpty()) {
            eyesClosed = false
            if (!busy && registeringName == null) {
                showStatus("Procurando rostos...", COLOR_NEUTRAL)
            }
            return
        }

        val biggest = faces.maxByOrNull { it.boundingBox.width() }!!
        trackBlink(biggest)

        val now = SystemClock.elapsedRealtime()
        if (busy || now - lastRun < 400) return

        val box = biggest.boundingBox
        if (box.width() < 150) {
            showStatus("Aproxime-se da camera", COLOR_NEUTRAL)
            return
        }

        val crop = cropFace(RectF(box)) ?: return
        busy = true
        lastRun = now

        modelExecutor.execute {
            val vec = try {
                model.embed(crop)
            } catch (e: Exception) {
                null
            }
            runOnUiThread {
                busy = false
                if (vec != null) {
                    handleEmbedding(vec)
                } else {
                    showStatus("Erro ao ler o rosto", COLOR_RED)
                }
            }
        }
    }

    private fun cropFace(box: RectF): Bitmap? {
        val bmp = previewView.bitmap ?: return null
        val sx = bmp.width.toFloat() / previewView.width
        val sy = bmp.height.toFloat() / previewView.height
        val padX = box.width() * 0.1f
        val padY = box.height() * 0.1f

        val left = ((box.left - padX) * sx).toInt().coerceAtLeast(0)
        val top = ((box.top - padY) * sy).toInt().coerceAtLeast(0)
        val right = ((box.right + padX) * sx).toInt().coerceAtMost(bmp.width)
        val bottom = ((box.bottom + padY) * sy).toInt().coerceAtMost(bmp.height)

        val w = right - left
        val h = bottom - top
        if (w < 20 || h < 20) return null
        return Bitmap.createBitmap(bmp, left, top, w, h)
    }

    private fun handleEmbedding(vec: FloatArray) {
        val name = registeringName
        if (name != null) {
            samples.add(vec)
            showStatus("Cadastrando $name... ${samples.size}/$SAMPLES", COLOR_BLUE)
            if (samples.size >= SAMPLES) {
                val sum = FloatArray(vec.size)
                for (s in samples) {
                    for (i in sum.indices) sum[i] += s[i]
                }
                val finalVec = FaceEmbedder.normalize(sum)
                store.save(name, finalVec)
                sync.uploadPerson(name, finalVec)
                registeringName = null
                samples.clear()
                showStatus("Cadastrado: $name", COLOR_GREEN)
            }
            return
        }

        val known = store.all()
        if (known.isEmpty()) {
            showStatus("Nenhuma pessoa cadastrada", COLOR_NEUTRAL)
            return
        }

        var bestName = ""
        var bestScore = -1f
        for ((n, v) in known) {
            val s = FaceEmbedder.similarity(vec, v)
            if (s > bestScore) {
                bestScore = s
                bestName = n
            }
        }
        val score = String.format(Locale.US, "%.2f", bestScore)

        if (bestScore < THRESHOLD) {
            showStatus("Nao reconhecido ($score)", COLOR_RED)
            return
        }

        if (store.isBlocked(bestName)) {
            logOnce(bestName, "BLOQUEADO")
            showStatus("ACESSO BLOQUEADO: $bestName", COLOR_RED)
            return
        }

        val blinkedRecently = SystemClock.elapsedRealtime() - blinkAt <= BLINK_WINDOW_MS
        if (blinkedRecently) {
            logOnce(bestName, "LIBERADO")
            showStatus("LIBERADO: $bestName ($score)", COLOR_GREEN)
            blinkAt = 0L
        } else {
            showStatus("$bestName: pisque os olhos ($score)", COLOR_BLUE)
        }
    }

    private fun logOnce(name: String, event: String) {
        val key = "$name|$event"
        val now = SystemClock.elapsedRealtime()
        val last = lastLogAt[key]
        if (last == null || now - last > 10_000L) {
            log.add(name, event)
            sync.uploadLog(name, event)
            lastLogAt[key] = now
        }
    }

    // ----- Administracao -----

    private fun askPin() {
        val input = EditText(this)
        input.hint = "Senha"
        input.inputType = InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_VARIATION_PASSWORD
        AlertDialog.Builder(this)
            .setTitle("Senha do administrador")
            .setView(input)
            .setPositiveButton("Entrar") { _, _ ->
                if (input.text.toString() == store.pin()) {
                    showAdminMenu()
                } else {
                    Toast.makeText(this, "Senha incorreta", Toast.LENGTH_SHORT).show()
                }
            }
            .setNegativeButton("Cancelar", null)
            .show()
    }

    private fun showAdminMenu() {
        val items = arrayOf(
            "Cadastrar pessoa",
            "Pessoas cadastradas",
            "Historico de acessos",
            "Conectar ao painel",
            "Trocar senha",
            "Apagar todos os cadastros"
        )
        AlertDialog.Builder(this)
            .setTitle("Administrar - ${sync.statusText}")
            .setItems(items) { _, which ->
                when (which) {
                    0 -> askName()
                    1 -> showPeople()
                    2 -> showLog()
                    3 -> connectDialog()
                    4 -> changePin()
                    5 -> confirmClear()
                }
            }
            .setNegativeButton("Fechar", null)
            .show()
    }

    private fun connectDialog() {
        val box = LinearLayout(this)
        box.orientation = LinearLayout.VERTICAL
        box.setPadding(48, 16, 48, 0)

        val email = EditText(this)
        email.hint = "E-mail do tablet"
        email.inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS
        email.setText(sync.savedEmail)

        val pass = EditText(this)
        pass.hint = "Senha do tablet"
        pass.inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD

        val tablet = EditText(this)
        tablet.hint = "Nome deste tablet (ex: Entrada)"

        box.addView(email)
        box.addView(pass)
        box.addView(tablet)

        AlertDialog.Builder(this)
            .setTitle("Conectar ao painel")
            .setView(box)
            .setPositiveButton("Conectar") { _, _ ->
                val e = email.text.toString().trim()
                val p = pass.text.toString()
                val t = tablet.text.toString().trim().ifEmpty { "Tablet" }
                if (e.isEmpty() || p.isEmpty()) {
                    Toast.makeText(this, "Preencha e-mail e senha", Toast.LENGTH_LONG).show()
                } else {
                    sync.saveCredentials(e, p, t)
                    Toast.makeText(this, "Conectando...", Toast.LENGTH_LONG).show()
                }
            }
            .setNegativeButton("Cancelar", null)
            .show()
    }

    private fun askName() {
        if (embedder == null) {
            Toast.makeText(this, "Modelo nao carregado", Toast.LENGTH_LONG).show()
            return
        }
        val input = EditText(this)
        input.hint = "Nome"
        AlertDialog.Builder(this)
            .setTitle("Nome da pessoa")
            .setView(input)
            .setPositiveButton("Cadastrar") { _, _ ->
                val name = input.text.toString().trim()
                if (name.isEmpty()) return@setPositiveButton
                if (store.exists(name)) {
                    Toast.makeText(
                        this,
                        "Ja existe. Use Pessoas cadastradas > Recadastrar rosto",
                        Toast.LENGTH_LONG
                    ).show()
                } else {
                    registerFor(name)
                }
            }
            .setNegativeButton("Cancelar", null)
            .show()
    }

    private fun registerFor(name: String) {
        if (sync.configured && !sync.ready) {
            Toast.makeText(
                this,
                "Sem conexao com o painel. Aguarde conectar e tente de novo.",
                Toast.LENGTH_LONG
            ).show()
            return
        }
        samples.clear()
        registeringName = name
        showStatus("Olhe para a camera, $name...", COLOR_BLUE)
    }

    private fun showPeople() {
        val names = store.names()
        if (names.isEmpty()) {
            Toast.makeText(this, "Nenhuma pessoa cadastrada", Toast.LENGTH_SHORT).show()
            return
        }
        val labels = names.map {
            if (store.isBlocked(it)) "$it  (bloqueado)" else it
        }.toTypedArray()
        AlertDialog.Builder(this)
            .setTitle("Pessoas cadastradas (${names.size})")
            .setItems(labels) { _, which -> personMenu(names[which]) }
            .setNegativeButton("Voltar", null)
            .show()
    }

    private fun personMenu(name: String) {
        val blocked = store.isBlocked(name)
        val items = arrayOf(
            if (blocked) "Desbloquear" else "Bloquear",
            "Renomear",
            "Recadastrar rosto",
            "Apagar"
        )
        AlertDialog.Builder(this)
            .setTitle(name)
            .setItems(items) { _, which ->
                when (which) {
                    0 -> {
                        store.setBlocked(name, !blocked)
                        sync.setBlocked(name, !blocked)
                        val msg = if (blocked) "$name desbloqueado" else "$name bloqueado"
                        Toast.makeText(this, msg, Toast.LENGTH_SHORT).show()
                    }
                    1 -> {
                        if (sync.configured) {
                            Toast.makeText(this, "Renomear: use o painel na internet", Toast.LENGTH_LONG).show()
                        } else {
                            renamePerson(name)
                        }
                    }
                    2 -> {
                        if (embedder == null) {
                            Toast.makeText(this, "Modelo nao carregado", Toast.LENGTH_LONG).show()
                        } else {
                            registerFor(name)
                        }
                    }
                    3 -> {
                        if (sync.configured) {
                            Toast.makeText(this, "Apagar: use o painel na internet", Toast.LENGTH_LONG).show()
                        } else {
                            confirmDelete(name)
                        }
                    }
                }
            }
            .setNegativeButton("Voltar", null)
            .show()
    }

    private fun renamePerson(oldName: String) {
        val input = EditText(this)
        input.setText(oldName)
        AlertDialog.Builder(this)
            .setTitle("Novo nome")
            .setView(input)
            .setPositiveButton("Salvar") { _, _ ->
                val newName = input.text.toString().trim()
                if (newName.isEmpty() || newName == oldName) return@setPositiveButton
                if (store.rename(oldName, newName)) {
                    Toast.makeText(this, "Renomeado", Toast.LENGTH_SHORT).show()
                } else {
                    Toast.makeText(this, "Esse nome ja existe", Toast.LENGTH_LONG).show()
                }
            }
            .setNegativeButton("Cancelar", null)
            .show()
    }

    private fun confirmDelete(name: String) {
        AlertDialog.Builder(this)
            .setTitle("Apagar $name?")
            .setPositiveButton("Apagar") { _, _ ->
                store.delete(name)
                Toast.makeText(this, "$name apagado", Toast.LENGTH_SHORT).show()
            }
            .setNegativeButton("Cancelar", null)
            .show()
    }

    private fun showLog() {
        val entries = log.recent(100)
        val text = if (entries.isEmpty()) {
            "Nenhum acesso registrado."
        } else {
            val fmt = SimpleDateFormat("dd/MM HH:mm", Locale.getDefault())
            entries.joinToString("\n") {
                "${fmt.format(Date(it.time))}   ${it.event}   ${it.name}"
            }
        }
        AlertDialog.Builder(this)
            .setTitle("Ultimos acessos")
            .setMessage(text)
            .setPositiveButton("Fechar", null)
            .show()
    }

    private fun changePin() {
        val input = EditText(this)
        input.hint = "Nova senha (minimo 4 numeros)"
        input.inputType = InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_VARIATION_PASSWORD
        AlertDialog.Builder(this)
            .setTitle("Trocar senha")
            .setView(input)
            .setPositiveButton("Salvar") { _, _ ->
                val p = input.text.toString().trim()
                if (p.length >= 4) {
                    store.setPin(p)
                    Toast.makeText(this, "Senha alterada", Toast.LENGTH_SHORT).show()
                } else {
                    Toast.makeText(this, "Minimo 4 numeros", Toast.LENGTH_LONG).show()
                }
            }
            .setNegativeButton("Cancelar", null)
            .show()
    }

    private fun confirmClear() {
        if (sync.configured) {
            Toast.makeText(this, "Apagar todos: use o painel na internet", Toast.LENGTH_LONG).show()
            return
        }
        AlertDialog.Builder(this)
            .setTitle("Apagar TODOS os cadastros?")
            .setPositiveButton("Apagar") { _, _ ->
                store.clear()
                showStatus("Cadastros apagados", COLOR_NEUTRAL)
            }
            .setNegativeButton("Cancelar", null)
            .show()
    }

    private fun showStatus(text: String, color: String) {
        statusText.text = text
        statusText.setBackgroundColor(Color.parseColor(color))
    }

    override fun onDestroy() {
        super.onDestroy()
        sync.stop()
        analysisExecutor.shutdown()
        modelExecutor.shutdown()
        embedder?.close()
        if (::detector.isInitialized) {
            detector.close()
        }
    }
}
