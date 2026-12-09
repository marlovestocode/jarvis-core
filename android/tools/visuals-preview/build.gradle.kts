// Renders the phone app's visuals (ambient skies, weather icons, live icons, charts) to PNG frames on a desktop JVM with
// Compose for Desktop, so they can be checked without a phone or an emulator. Not part of the app build.
//   gradle -p android/tools/visuals-preview render --args="out all"      (or: icons | live | charts | ambient | storm | radar)
// It compiles the app's own visual files from app/src (they use only common Compose APIs); Stub.kt stands in for Theme.kt.
plugins {
    kotlin("jvm") version "1.9.22"
    id("org.jetbrains.compose") version "1.5.12"
}
val phone = "../../app/src/main/java/ai/jarvis/phone"
val visuals = listOf("Sky.kt", "Ambient.kt", "WxIcons.kt", "LiveIcons.kt", "Charts.kt", "Storm.kt", "RadarArt.kt")
dependencies {
    implementation(compose.desktop.currentOs)
    implementation(compose.material3)
    implementation("org.json:json:20250107")   // RadarArt.kt parses the PC's answer
    testImplementation("junit:junit:4.13.2")
}
sourceSets {
    main { kotlin.srcDir(phone); kotlin.include("*.kt"); kotlin.exclude { it.file.parentFile.canonicalPath == file(phone).canonicalPath && it.name !in visuals } }
    test { kotlin.srcDir("../../app/src/test/java"); kotlin.include("**/VisualsTest.kt", "**/RadarTest.kt") }
}
tasks.register<JavaExec>("render") { classpath = sourceSets["main"].runtimeClasspath; mainClass.set("RenderKt") }
