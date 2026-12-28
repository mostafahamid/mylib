package com.buffy.library.nativeapp

private val separators = Regex("[^\\p{L}\\p{N}]+")
internal fun normalize(text: String): String = text.lowercase().replace('ي','ی')
    .replace('ك','ک').replace('آ','ا').replace('أ','ا').replace('إ','ا')
    .map { if (it.isDigit()) '0' + it.digitToInt() else it }
    .joinToString("").replace(separators, " ").trim()

// Accept one letter replaced, inserted or missing in a word.
private fun near(word: String, term: String): Boolean {
    if (kotlin.math.abs(word.length - term.length) > 1 || term.length < 4 || term.all { it.isDigit() }) return false
    var i = 0
    var j = 0
    var changed = false
    while (i < word.length && j < term.length) {
        if (word[i] == term[j]) {
            i++
            j++
        } else {
            if (changed) return false
            changed = true
            if (word.length >= term.length) i++
            if (word.length <= term.length) j++
        }
    }
    return !changed || (i == word.length && j == term.length)
}

internal fun findTitles(titles: List<Title>, query: String, sort: String): List<Title> {
    val words = normalize(query).split(" ").filter { it.isNotEmpty() }
    var results = titles.filter { title -> words.all { title.searchKey.contains(it) } }
    if (results.isEmpty() && words.any { it.length >= 4 }) {
        results = titles.filter { title -> words.all { term ->
            title.searchKey.contains(term) || title.searchKey.split(" ").any { near(it, term) }
        } }
    }
    return when (sort) {
        "امتیاز" -> results.sortedByDescending { it.rating }
        "محبوبیت" -> results.sortedWith(compareByDescending<Title> { it.matches(30) }.thenByDescending { it.rating })
        "تازه‌ها" -> results.sortedByDescending { it.updated }
        else -> results
    }
}
