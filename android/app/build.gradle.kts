import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// The Google Play build's upload key (README, Google Play): keystore.properties, kept out of git.
val upload = Properties().apply {
    rootProject.file("keystore.properties").takeIf { it.exists() }?.inputStream()?.use { load(it) }
}

android {
    namespace = "app.twogether"
    compileSdk = 36
    // Matches Arch's AUR android-sdk-build-tools; AGP would otherwise try to download its default.
    buildToolsVersion = "37.0.0"

    defaultConfig {
        applicationId = "app.twogether"
        // 29: typed foreground services.
        minSdk = 29
        targetSdk = 36
        // Raise both for every release (versionName in ../Cargo.toml too): phones and Play only take a higher versionCode.
        versionCode = 29
        versionName = "1.9.17"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    signingConfigs {
        if (!upload.isEmpty) create("upload") {
            storeFile = file(upload.getProperty("storeFile"))
            storePassword = upload.getProperty("storePassword")
            keyAlias = upload.getProperty("keyAlias")
            keyPassword = upload.getProperty("keyPassword")
        }
    }

    buildTypes {
        debug {
            // -Pcoverage: which lines the tests ran (make e2e-android).
            enableAndroidTestCoverage = project.hasProperty("coverage")
            enableUnitTestCoverage = project.hasProperty("coverage")
            // -Pshrunk: made smaller like the release below, to run the phone tests on that code.
            val shrunk = project.hasProperty("shrunk")
            isDebuggable = !shrunk
            isMinifyEnabled = shrunk
            isShrinkResources = shrunk
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "shrunk-tests.pro")
        }
        release {
            // R8: only the code and resources the app uses. The bundle brings the names Play needs to
            // keep crash reports readable.
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"))
        }
        // For Google Play (./gradlew bundlePlay), which also updates it.
        create("play") {
            initWith(getByName("release"))
            signingConfig = signingConfigs.findByName("upload")
        }
    }
    // Every phone gets both languages: a caller's Persian name is said in Persian on an English phone too (CallerVoice).
    bundle {
        language { enableSplit = false }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
}

androidComponents {
    // Play has its own app ID: app.twogether looks like the domain twogether.app, which isn't ours.
    // Builds from Android Studio keep app.twogether, so they sit beside the Play app.
    onVariants(selector().withBuildType("play")) { it.applicationId.set("you.me.twogether") }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation(platform("com.google.firebase:firebase-bom:33.7.0"))
    implementation("com.google.firebase:firebase-messaging")
    // Updates come from Google Play only (in-app updates); a build not installed from Play gets none.
    implementation("com.google.android.play:app-update:2.1.0")
    constraints {
        // Firebase brings fragment 1.0.0 (via play-services-base); registerForActivityResult needs 1.3+.
        implementation("androidx.fragment:fragment:1.8.5")
    }
    testImplementation("junit:junit:4.13.2")
    // The phone as a person uses it (src/androidTest).
    androidTestImplementation("androidx.test:runner:1.7.0")
    androidTestImplementation("androidx.test.ext:junit:1.3.0")
    androidTestImplementation("androidx.test.uiautomator:uiautomator:2.3.0")
}
