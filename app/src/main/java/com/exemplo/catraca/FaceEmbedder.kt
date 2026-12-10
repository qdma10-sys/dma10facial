package com.exemplo.catraca

import android.content.Context
import android.graphics.Bitmap
import org.tensorflow.lite.DataType
import org.tensorflow.lite.Interpreter
import java.io.FileInputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.channels.FileChannel
import kotlin.math.max
import kotlin.math.roundToInt
import kotlin.math.sqrt

class FaceEmbedder(context: Context, modelFile: String) {

    private val interpreter: Interpreter
    private val inputSize: Int
    private val inputType: DataType
    private val inputScale: Float
    private val inputZero: Int
    private val outputType: DataType
    private val outputScale: Float
    private val outputZero: Int
    private val outputDim: Int

    init {
        val fd = context.assets.openFd(modelFile)
        val channel = FileInputStream(fd.fileDescriptor).channel
        val model = channel.map(FileChannel.MapMode.READ_ONLY, fd.startOffset, fd.declaredLength)
        val options = Interpreter.Options().apply { setNumThreads(4) }
        interpreter = Interpreter(model, options)

        val inTensor = interpreter.getInputTensor(0)
        inputSize = inTensor.shape()[1]
        inputType = inTensor.dataType()
        inputScale = inTensor.quantizationParams().scale
        inputZero = inTensor.quantizationParams().zeroPoint

        val outTensor = interpreter.getOutputTensor(0)
        outputType = outTensor.dataType()
        outputScale = outTensor.quantizationParams().scale
        outputZero = outTensor.quantizationParams().zeroPoint
        outputDim = outTensor.shape()[1]
    }

    @Synchronized
    fun embed(face: Bitmap): FloatArray {
        val scaled = Bitmap.createScaledBitmap(face, inputSize, inputSize, true)
        val pixels = IntArray(inputSize * inputSize)
        scaled.getPixels(pixels, 0, inputSize, 0, 0, inputSize, inputSize)

        val n = pixels.size * 3
        val values = FloatArray(n)
        var sum = 0.0
        var i = 0
        for (p in pixels) {
            val r = ((p shr 16) and 0xFF).toFloat()
            val g = ((p shr 8) and 0xFF).toFloat()
            val b = (p and 0xFF).toFloat()
            values[i++] = r
            values[i++] = g
            values[i++] = b
            sum += (r + g + b)
        }
        val mean = (sum / n).toFloat()
        var sq = 0.0
        for (v in values) {
            val d = v - mean
            sq += d * d
        }
        val std = max(sqrt(sq / n).toFloat(), 1f / sqrt(n.toFloat()))

        val bytesIn = if (inputType == DataType.FLOAT32) 4 else 1
        val input = ByteBuffer.allocateDirect(n * bytesIn).order(ByteOrder.nativeOrder())
        for (v in values) {
            val x = (v - mean) / std
            when (inputType) {
                DataType.FLOAT32 -> input.putFloat(x)
                DataType.INT8 -> {
                    val q = (x / inputScale + inputZero).roundToInt().coerceIn(-128, 127)
                    input.put(q.toByte())
                }
                else -> {
                    val q = (x / inputScale + inputZero).roundToInt().coerceIn(0, 255)
                    input.put(q.toByte())
                }
            }
        }
        input.rewind()

        val bytesOut = if (outputType == DataType.FLOAT32) 4 else 1
        val output = ByteBuffer.allocateDirect(outputDim * bytesOut).order(ByteOrder.nativeOrder())
        interpreter.run(input, output)
        output.rewind()

        val result = FloatArray(outputDim)
        for (j in 0 until outputDim) {
            result[j] = when (outputType) {
                DataType.FLOAT32 -> output.float
                DataType.INT8 -> (output.get().toInt() - outputZero) * outputScale
                else -> ((output.get().toInt() and 0xFF) - outputZero) * outputScale
            }
        }
        return normalize(result)
    }

    fun close() {
        interpreter.close()
    }

    companion object {
        fun normalize(v: FloatArray): FloatArray {
            var s = 0.0
            for (x in v) s += x * x
            val norm = max(sqrt(s).toFloat(), 1e-10f)
            return FloatArray(v.size) { v[it] / norm }
        }

        fun similarity(a: FloatArray, b: FloatArray): Float {
            var dot = 0f
            for (i in a.indices) dot += a[i] * b[i]
            return dot
        }
    }
}
