import javax.inject.Inject

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.plugin.compose")
}

android {
    namespace = "hu.transtrack.app"
    compileSdk { version = release(37) { minorApiLevel = 1 } }
    ndkVersion = "28.2.13676358"
    defaultConfig {
        applicationId = "hu.transtrack.app"
        minSdk = 26
        targetSdk = 37
        versionCode = 1
        versionName = "1.0"
        ndk { abiFilters += listOf("arm64-v8a", "x86_64") }
    }
    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            // Good for putting the app straight on a phone. Google Play needs a key of your own here.
            signingConfig = signingConfigs.getByName("debug")
        }
    }
    buildFeatures { compose = true }
}

dependencies {
    implementation(platform("androidx.compose:compose-bom:2026.12.00"))
    implementation("androidx.compose.material3:material3")
    implementation("androidx.activity:activity-compose:1.13.1")
    implementation("androidx.core:core-ktx:1.20.0")
}

/** Builds the Rust library in ../core for every kind of phone in abiFilters. */
abstract class BuildCore @Inject constructor(private val exec: ExecOperations) : DefaultTask() {
    @get:InputFiles @get:PathSensitive(PathSensitivity.RELATIVE) abstract val sources: ConfigurableFileCollection
    @get:Internal abstract val core: DirectoryProperty
    @get:Internal abstract val ndk: DirectoryProperty
    @get:OutputDirectory abstract val out: DirectoryProperty

    @TaskAction fun build() {
        val bin = ndk.get().dir("toolchains/llvm/prebuilt").asFile.listFiles()!!.first { it.isDirectory }.resolve("bin")
        for ((abi, target) in mapOf("arm64-v8a" to "aarch64-linux-android", "x86_64" to "x86_64-linux-android")) {
            val name = target.replace('-', '_'); val clang = "$bin/${target}26-clang"
            exec.exec {
                workingDir = core.get().asFile
                environment("PATH", System.getProperty("user.home") + "/.cargo/bin:" + System.getenv("PATH"))
                environment("CARGO_TARGET_${name.uppercase()}_LINKER", clang)
                environment("CC_$name", clang); environment("CXX_$name", "$clang++"); environment("AR_$name", "$bin/llvm-ar")
                environment("ANDROID_NDK_ROOT", ndk.get().asFile.path)
                commandLine("sh", "-c", "rustup target add $target 2>/dev/null; cargo rustc --release --lib --crate-type cdylib --target $target")
            }
            core.get().file("target/$target/release/libtranstrack.so").asFile.copyTo(out.get().file("$abi/libtranstrack.so").asFile, overwrite = true)
        }
    }
}
val buildCore = tasks.register<BuildCore>("buildCore") {
    core = rootProject.layout.projectDirectory.dir("../core")
    ndk = androidComponents.sdkComponents.ndkDirectory
    sources.from(core.map { it.dir("src") }, core.map { it.file("Cargo.toml") }, core.map { it.file("Cargo.lock") }, rootProject.layout.projectDirectory.dir("../web"))
}
androidComponents.onVariants { it.sources.jniLibs?.addGeneratedSourceDirectory(buildCore, BuildCore::out) }
