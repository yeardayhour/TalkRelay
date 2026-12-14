import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

val localProps = Properties().apply {
    val propsFile = rootProject.file("local.properties")
    if (propsFile.exists()) {
        propsFile.inputStream().use { load(it) }
    }
}

fun propOrEmpty(key: String): String {
    return (localProps.getProperty(key) ?: System.getenv(key) ?: "")
        .replace("\\", "\\\\")
        .replace("\"", "\\\"")
}

android {
    namespace = "com.talkrelay.android"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.talkrelay.android"
        minSdk = 26
        targetSdk = 35
        versionCode = 1
        versionName = "1.0.0"

        buildConfigField("String", "GEMINI_API_KEY", "\"${propOrEmpty("GEMINI_API_KEY")}\"")
        buildConfigField("String", "GEMINI_API_KEY_BACKUP", "\"${propOrEmpty("GEMINI_API_KEY_BACKUP")}\"")
        buildConfigField("String", "SERVER_URL", "\"${propOrEmpty("TALKRELAY_SERVER_URL")}\"")
        buildConfigField("String", "BRIDGE_TOKEN", "\"${propOrEmpty("TALKRELAY_BRIDGE_TOKEN")}\"")
    }

    buildFeatures {
        buildConfig = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("com.google.android.material:material:1.12.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
}
