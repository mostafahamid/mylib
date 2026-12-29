import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}

// Release signing reads android/key.properties (not committed) or environment variables.
val uploadKeyFile = rootProject.file("key.properties")
val uploadKeyProps = Properties().apply {
    if (uploadKeyFile.exists()) uploadKeyFile.inputStream().use { load(it) }
}
val uploadStorePath = System.getenv("ANDROID_KEYSTORE_PATH") ?: uploadKeyProps.getProperty("storeFile")
val uploadStorePassword = System.getenv("ANDROID_KEYSTORE_PASSWORD") ?: uploadKeyProps.getProperty("storePassword")
val uploadKeyAlias = System.getenv("ANDROID_KEY_ALIAS") ?: uploadKeyProps.getProperty("keyAlias")
val uploadKeyPassword = System.getenv("ANDROID_KEY_PASSWORD") ?: uploadKeyProps.getProperty("keyPassword")

// Keep index and detail shards from the same publication for offline browsing.
val catalogAssets = tasks.register<Sync>("catalogAssets") {
    from(rootProject.file("../site")) { include("data-index.js", "shards-*.js") }
    into(layout.buildDirectory.dir("generated/catalogAssets"))
}

android {
    sourceSets["main"].assets.srcDir(layout.buildDirectory.dir("generated/catalogAssets"))
    namespace = "com.buffy.library.nativeapp"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.buffy.library.nativeapp"
        minSdk = 24
        targetSdk = 35
        versionCode = 11
        versionName = "2.6"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    signingConfigs {
        if (uploadStorePath != null && uploadStorePassword != null && uploadKeyAlias != null && uploadKeyPassword != null) {
            create("release") {
                storeFile = rootProject.file(uploadStorePath)
                storePassword = uploadStorePassword
                keyAlias = uploadKeyAlias
                keyPassword = uploadKeyPassword
            }
        }
    }

    // CI debug signing keys rotate. Keep the prior preview and its local data installed.
    // Release uses the plain applicationId and the upload key for Google Play.
    buildTypes {
        getByName("debug") { applicationIdSuffix = ".preview3" }
        getByName("release") {
            isMinifyEnabled = false
            signingConfig = signingConfigs.findByName("release")
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
    buildFeatures { compose = true }
}

dependencies {
    implementation("com.squareup.retrofit2:retrofit:2.11.0")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("com.google.code.gson:gson:2.11.0")
    implementation("io.coil-kt:coil-compose:2.7.0")
    implementation("androidx.lifecycle:lifecycle-viewmodel-ktx:2.8.7")
    testImplementation("junit:junit:4.13.2")
    testImplementation("com.squareup.okhttp3:mockwebserver:4.12.0")
    implementation(platform("androidx.compose:compose-bom:2024.12.01"))
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material:material-icons-core")
    debugImplementation("androidx.compose.ui:ui-test-manifest")
    androidTestImplementation(platform("androidx.compose:compose-bom:2024.12.01"))
    androidTestImplementation("androidx.compose.ui:ui-test-junit4")
    implementation("androidx.activity:activity-compose:1.10.0")
    implementation("androidx.work:work-runtime-ktx:2.9.1")
    implementation("androidx.media3:media3-exoplayer:1.5.1")
    implementation("androidx.media3:media3-exoplayer-hls:1.5.1")
    implementation("androidx.media3:media3-exoplayer-dash:1.5.1")
    implementation("androidx.media3:media3-ui:1.5.1")
    androidTestImplementation("androidx.test:runner:1.6.2")
    androidTestImplementation("androidx.test:core-ktx:1.6.1")
    androidTestImplementation("androidx.test.ext:junit:1.2.1")
}

tasks.named("preBuild") { dependsOn(catalogAssets) }
