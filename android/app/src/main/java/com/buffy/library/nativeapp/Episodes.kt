package com.buffy.library.nativeapp

import com.google.gson.JsonArray
import com.google.gson.JsonParser

data class Source(val url: String, val label: String)
data class Episode(
    val label: String,
    val sources: List<Source>,
    val season: Int? = null,
    val number: Int? = null,
)

data class Details(
    val episodes: List<Episode>,
    val synopsis: String,
    val originalName: String,
    val backdrop: String?,
    val airDay: String,
    val trailer: String?,
    val cast: List<Pair<String, String?>>,
    val status: String,
    val next: String,
    val introEnd: Int,
    val directors: List<String> = emptyList(),
    val runtime: Int = 0,
)

private fun JsonArray.source(dubbed: Boolean = false): Source? {
    val url = get(0).asString
    if (!url.startsWith("https://")) return null
    val label = listOfNotNull(
        get(1).asString.ifBlank { "نسخهٔ اصلی" },
        if (dubbed || (size() > 3 && get(3).asInt == 1)) "دوبله" else when (get(2).asString) {
            "soft" -> "زیرنویس فارسی قابل انتخاب"
            "hard" -> "زیرنویس چسبیده"
            "nosub" -> "بدون زیرنویس"
            else -> "وضعیت زیرنویس نامشخص"
        }
    ).joinToString(" · ")
    return Source(url, label)
}

internal fun parseDetails(script: String, title: Title): Details {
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
                Episode(label, ep[1].asJsonArray.mapNotNull { it.asJsonArray.source() }
                    .distinctBy { it.url }, number, ep[0].asInt)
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
    return Details(
        episodes.filter { it.sources.isNotEmpty() },
        record["ov"]?.asString.orEmpty(),
        record["on"]?.asString.orEmpty(),
        imageUrl(record["b"]?.asString.orEmpty(), 780),
        record["ad"]?.asString.orEmpty(),
        previewUrl(record["preview"]?.asString) ?: previewUrl(record["trailer"]?.asString)
            ?: sourceTeaser(title),
        record.getAsJsonArray("cast")?.map { actor ->
            val pair = actor.asJsonArray
            pair[0].asString to imageUrl(pair[1].asString, 185)
        }.orEmpty(),
        record["status"]?.asString.orEmpty(),
        record["next"]?.asString.orEmpty(),
        record["introEnd"]?.asInt ?: 0,
        record.getAsJsonArray("directors")?.map { it.asString }.orEmpty(),
        record["runtime"]?.asInt ?: 0,
    )
}
