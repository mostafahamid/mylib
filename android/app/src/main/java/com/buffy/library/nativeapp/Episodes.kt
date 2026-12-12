package com.buffy.library.nativeapp

import com.google.gson.JsonArray
import com.google.gson.JsonParser

data class Source(val url: String, val label: String)
data class Episode(val label: String, val sources: List<Source>)

private fun JsonArray.source(dubbed: Boolean = false): Source? {
    val url = get(0).asString
    if (!url.startsWith("https://")) return null
    val label = listOfNotNull(
        get(1).asString.ifBlank { "پخش" },
        if (dubbed || (size() > 3 && get(3).asInt == 1)) "دوبله" else null,
        when (get(2).asString) {
            "soft" -> "زیرنویس قابل انتخاب"
            "hard" -> "زیرنویس چسبیده"
            else -> null
        }
    ).joinToString(" · ")
    return Source(url, label)
}

internal fun parseEpisodes(script: String, title: Title): List<Episode> {
    val start = "window.LIB_SHARD(${title.shard},"
    require(script.startsWith(start))
    val shard = JsonParser.parseString(script.trimEnd().removePrefix(start).removeSuffix(");")).asJsonObject
    val record = shard.getAsJsonArray("recs")[title.index - shard["start"].asInt].asJsonObject
    val seasons = record.getAsJsonArray("s")
    val episodes = if (seasons != null) {
        seasons.flatMap { season ->
            val number = season.asJsonArray[0].asInt
            season.asJsonArray[1].asJsonArray.map { row ->
                val ep = row.asJsonArray
                val label = if (number == 0) "سایر نسخه‌ها" else "فصل $number · قسمت ${ep[0].asInt}"
                Episode(label, ep[1].asJsonArray.mapNotNull { it.asJsonArray.source() })
            }
        }
    } else {
        val sources = buildList {
            for (key in listOf("dub", "d")) {
                record.getAsJsonArray(key)?.forEach { link ->
                    link.asJsonArray.source(key == "dub")?.let { add(it) }
                }
            }
            record.getAsJsonArray("alt")?.source()?.let { add(it) }
        }
        listOf(Episode("پخش", sources.distinctBy { it.url }))
    }
    return episodes.filter { it.sources.isNotEmpty() }
}
