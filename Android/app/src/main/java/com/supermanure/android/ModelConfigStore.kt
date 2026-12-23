package com.supermanure.android

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import android.util.Log
import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.security.GeneralSecurityException
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** Keystore-backed AES-GCM storage for the narration model config (including apiKey). */
class ModelConfigStore(private val dir: File) {
    data class Config(
        val endpoint: String = "",
        val apiKey: String = "",
        val model: String = "",
        val maxTokens: Int = 1024,
    )

    private val keyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    private val file = File(dir, "model.v1.enc")

    @Synchronized
    fun getSecret(key: String): String? {
        if (key != SECRET_KEY) return null
        return try {
            readEncrypted()
        } catch (e: GeneralSecurityException) {
            Log.e(TAG, "读取模型配置失败", e)
            throw IllegalStateException("读取模型配置失败：${e.message}", e)
        } catch (e: IOException) {
            Log.e(TAG, "读取模型配置失败", e)
            throw IllegalStateException("读取模型配置失败：${e.message}", e)
        }
    }

    @Synchronized
    fun setSecret(key: String, value: String) {
        if (key != SECRET_KEY) return
        try {
            writeEncrypted(value)
        } catch (e: GeneralSecurityException) {
            Log.e(TAG, "保存模型配置失败", e)
            throw IllegalStateException("保存模型配置失败：${e.message}", e)
        } catch (e: IOException) {
            Log.e(TAG, "保存模型配置失败", e)
            throw IllegalStateException("保存模型配置失败：${e.message}", e)
        }
    }

    fun load(): Config {
        val raw = try {
            getSecret(SECRET_KEY)
        } catch (_: IllegalStateException) {
            null
        } ?: return Config()
        return try {
            val obj = JSONObject(raw)
            Config(
                endpoint = obj.optString("endpoint", ""),
                apiKey = obj.optString("apiKey", ""),
                model = obj.optString("model", ""),
                maxTokens = obj.optInt("maxTokens", 1024),
            )
        } catch (_: Exception) {
            Config()
        }
    }

    private fun ensureKey(): SecretKey {
        val entry = keyStore.getEntry(KEY_ALIAS, null)
        if (entry is KeyStore.SecretKeyEntry) return entry.secretKey
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        val spec = KeyGenParameterSpec.Builder(
            KEY_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setRandomizedEncryptionRequired(true)
            .build()
        generator.init(spec)
        return generator.generateKey()
    }

    private fun readEncrypted(): String? {
        if (!file.exists()) return null
        val text = file.readText(Charsets.US_ASCII).trim()
        if (!text.startsWith(PREFIX)) return null
        val payload = Base64.decode(text.removePrefix(PREFIX), Base64.NO_WRAP)
        if (payload.size <= IV_SIZE + TAG_BITS / 8) return null
        val iv = payload.copyOfRange(0, IV_SIZE)
        val cipherText = payload.copyOfRange(IV_SIZE, payload.size)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, ensureKey(), GCMParameterSpec(TAG_BITS, iv))
        return String(cipher.doFinal(cipherText), Charsets.UTF_8)
    }

    private fun writeEncrypted(plain: String) {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        // AndroidKeyStore with randomizedEncryptionRequired generates the IV itself.
        cipher.init(Cipher.ENCRYPT_MODE, ensureKey())
        val iv = cipher.iv
        val cipherText = cipher.doFinal(plain.toByteArray(Charsets.UTF_8))
        val payload = iv + cipherText
        val encoded = PREFIX + Base64.encodeToString(payload, Base64.NO_WRAP)
        val tmp = File(dir, ".${file.name}.tmp")
        tmp.writeText(encoded, Charsets.US_ASCII)
        if (!tmp.renameTo(file)) {
            file.writeText(encoded, Charsets.US_ASCII)
            tmp.delete()
        }
    }

    companion object {
        private const val TAG = "supermanure-secrets"
        private const val SECRET_KEY = "model.v1"
        private const val KEY_ALIAS = "supermanure.model.key"
        private const val PREFIX = "v1:"
        private const val IV_SIZE = 12
        private const val TAG_BITS = 128
    }
}
