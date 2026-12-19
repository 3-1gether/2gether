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
        // 29: X509 access for certificate pinning and typed foreground services.
        minSdk = 29
        targetSdk = 36
        // Raise both for every APK put on the server: phones update to a higher versionCode.
        versionCode = 14
        versionName = "1.9.4"
        // Updates from the server (Updater); the Play build gets them from Play instead.
        buildConfigField("boolean", "SELF_UPDATE", "true")
    }
    buildFeatures {
        buildConfig = true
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
        release {
            isMinifyEnabled = false
        }
        // For Google Play (./gradlew bundlePlay): Play doesn't allow an app to update itself.
        create("play") {
            initWith(getByName("release"))
            buildConfigField("boolean", "SELF_UPDATE", "false")
            signingConfig = signingConfigs.findByName("upload")
        }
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
    // The server's APK keeps app.twogether, so the phones that have it keep updating.
    onVariants(selector().withBuildType("play")) { it.applicationId.set("you.me.twogether") }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation(platform("com.google.firebase:firebase-bom:33.7.0"))
    implementation("com.google.firebase:firebase-messaging")
    // The Play build suggests Play's updates (in-app updates); the other builds update from the server.
    implementation("com.google.android.play:app-update:2.1.0")
    constraints {
        // Firebase brings fragment 1.0.0 (via play-services-base); registerForActivityResult needs 1.3+.
        implementation("androidx.fragment:fragment:1.8.5")
    }
    testImplementation("junit:junit:4.13.2")
}
