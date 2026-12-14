plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// Ringing while the app is closed needs the Firebase project's config (see README); without it
// the app still builds and rings only while open.
if (file("google-services.json").exists()) apply(plugin = "com.google.gms.google-services")

android {
    namespace = "app.twogether"
    compileSdk = 35
    // Matches Arch's AUR android-sdk-build-tools; AGP would otherwise try to download its default.
    buildToolsVersion = "37.0.0"

    defaultConfig {
        applicationId = "app.twogether"
        // 29: X509 access for certificate pinning and typed foreground services.
        minSdk = 29
        targetSdk = 35
        // Raise both for every APK put on the server: phones update to a higher versionCode.
        versionCode = 2
        versionName = "1.1"
    }

    buildTypes {
        release {
            isMinifyEnabled = false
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

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.activity:activity-ktx:1.9.3")
    implementation(platform("com.google.firebase:firebase-bom:33.7.0"))
    implementation("com.google.firebase:firebase-messaging")
    constraints {
        // Firebase brings fragment 1.0.0 (via play-services-base); registerForActivityResult needs 1.3+.
        implementation("androidx.fragment:fragment:1.8.5")
    }
    testImplementation("junit:junit:4.13.2")
    // Android's own org.json in unit tests (android.jar has only stubs there).
    testImplementation("org.json:json:20240303")
}
