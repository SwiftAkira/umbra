plugins {
    id("com.android.library")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "app.umbra.vpn"
    compileSdk = 36

    defaultConfig {
        minSdk = 24
        consumerProguardFiles("consumer-rules.pro")
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }

    // libgojni.so for every ABI, unpacked from xraybridge.aar by native/xraybridge/build-android.sh
    sourceSets["main"].jniLibs.srcDirs("libs/jni")

    // geoip.dat / geosite.dat are already compressed protobuf; don't waste time recompressing
    androidResources {
        noCompress += listOf("dat")
    }
}

val bridgeJar = file("libs/xraybridge.jar")
if (!bridgeJar.exists()) {
    logger.warn(
        "umbra: ${bridgeJar.path} is missing – run apps/client/native/xraybridge/build-android.sh first"
    )
}

dependencies {
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.appcompat:appcompat:1.7.0")
    // Java side of the gomobile bridge (the .so files come from libs/jni)
    implementation(files("libs/xraybridge.jar"))
    implementation(project(":tauri-android"))
}
