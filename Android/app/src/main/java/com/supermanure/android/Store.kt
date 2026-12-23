package com.supermanure.android

import java.io.File
import java.io.IOException

/** Atomic, synchronous file-backed KV store used by the QuickJS engine via __host. */
class Store(private val dir: File) {
    init {
        if (!dir.exists() && !dir.mkdirs()) throw IOException("无法创建存档目录: ${dir.absolutePath}")
    }

    @Synchronized
    fun get(key: String): String? {
        val file = fileFor(key)
        return if (file.exists()) file.readText(Charsets.UTF_8) else null
    }

    @Synchronized
    fun set(key: String, value: String) {
        val file = fileFor(key)
        val tmp = File(dir, ".${file.name}.tmp")
        tmp.writeText(value, Charsets.UTF_8)
        if (!tmp.renameTo(file)) {
            file.writeText(value, Charsets.UTF_8)
            tmp.delete()
        }
    }

    private fun fileFor(key: String): File {
        require(key.isNotEmpty() && key.all { it.isLetterOrDigit() || it in "._-" }) { "非法存储键: $key" }
        return File(dir, "$key.json")
    }
}
