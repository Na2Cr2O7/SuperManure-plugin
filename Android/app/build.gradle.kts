plugins {
    id("com.android.application")
}

android {
    namespace = "com.supermanure.android"
    compileSdk = 36

    defaultConfig {
        applicationId = "com.supermanure.android"
        minSdk = 26
        targetSdk = 35
        versionCode = 6
        versionName = "1.0.261224"
        ndk {
            abiFilters += listOf("arm64-v8a", "armeabi-v7a")
        }
    }

    signingConfigs {
        create("release") {
            storeFile = file("../keystore/supermanure.jks")
            storePassword = project.property("SUPERMANURE_STORE_PASSWORD").toString()
            keyPassword = project.property("SUPERMANURE_KEY_PASSWORD").toString()
            keyAlias = project.property("SUPERMANURE_KEY_ALIAS").toString()
        }
    }

    buildTypes {
        debug {
            signingConfig = signingConfigs.getByName("release")
        }
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.getByName("release")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    externalNativeBuild {
        cmake {
            path = file("../cpp/CMakeLists.txt")
            version = "3.22.1"
        }
    }
}

dependencies {
    implementation("androidx.webkit:webkit:1.15.0")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
}
