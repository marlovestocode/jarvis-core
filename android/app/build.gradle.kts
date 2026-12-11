import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}

// Not in the repo: local.properties (sdk.dir, jarvis.host = the PC's ts.net name) and signing.properties (the release key).
val local = Properties().apply { rootProject.file("local.properties").takeIf { it.exists() }?.inputStream()?.use { load(it) } }
val signing = Properties().apply { rootProject.file("signing.properties").takeIf { it.exists() }?.inputStream()?.use { load(it) } }

android {
    namespace = "ai.jarvis.phone"
    compileSdk = 36

    defaultConfig {
        applicationId = "ai.jarvis.phone"
        minSdk = 30
        targetSdk = 36
        versionCode = 1
        versionName = "1.0"
        buildConfigField("String", "JARVIS_HOST", "\"${local.getProperty("jarvis.host", "")}\"")
    }

    signingConfigs {
        if (signing.getProperty("storeFile") != null) create("release") {
            storeFile = file(signing.getProperty("storeFile"))
            storePassword = signing.getProperty("storePassword")
            keyAlias = signing.getProperty("keyAlias")
            keyPassword = signing.getProperty("keyPassword")
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            signingConfigs.findByName("release")?.let { signingConfig = it }
        }
        // R8-optimised like release, but signed with the debug key: it installs over the debug app on the phone (same
        // signature, so the Keystore pairing keys survive) and runs Compose at release speed. Debug Compose is several
        // times slower and is what made opening cards stutter.
        create("smooth") {
            initWith(getByName("release"))
            signingConfig = signingConfigs.getByName("debug")
            matchingFallbacks += listOf("release")
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
    buildFeatures { compose = true; buildConfig = true }
}

dependencies {
    val bom = platform("androidx.compose:compose-bom:2025.04.01")
    implementation(bom)
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.foundation:foundation")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.animation:animation")
    implementation("androidx.activity:activity-compose:1.10.1")
    implementation("androidx.core:core-ktx:1.16.0")
    implementation("androidx.fragment:fragment-ktx:1.8.6")
    implementation("androidx.biometric:biometric:1.1.0")
    // home-screen widgets (owner OK 2026-12-06)
    implementation("androidx.glance:glance-appwidget:1.1.1")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.8.7")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.10.2")
    // installs the baseline profile (src/main/baseline-prof.txt plus the ones Compose ships) on a sideloaded APK too, so the
    // startup path runs precompiled from the first open instead of interpreted until the phone gets round to it
    implementation("androidx.profileinstaller:profileinstaller:1.4.1")
    // Look (Look.kt): the live camera view, and its frame read back to ask about
    val camerax = "1.4.2"
    implementation("androidx.camera:camera-camera2:$camerax")
    implementation("androidx.camera:camera-lifecycle:$camerax")
    implementation("androidx.camera:camera-view:$camerax")
    // a task borrowing the phone (TaskPhone.kt): the SMS User Consent prompt reads one text he allows, so no READ_SMS permission
    implementation("com.google.android.gms:play-services-auth-api-phone:18.1.0")
    // Measure (Measure.kt): ARCore tracks the phone in 3D and ML Kit cuts the object out, both on the phone (cloud modes stay off)
    implementation("com.google.ar:core:1.57.0")
    implementation("com.google.android.gms:play-services-mlkit-subject-segmentation:16.0.0-beta1")
    testImplementation("junit:junit:4.13.2")
    // the real org.json for the JVM unit tests (android.jar only has stubs there); test classpath only, not in the app
    testImplementation("org.json:json:20250107")
}
