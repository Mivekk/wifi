import type { NextConfig } from "next"

const nextConfig: NextConfig = {
  // serialport ładuje natywny moduł, więc nie może być bundlowany.
  serverExternalPackages: ["serialport"],
}

export default nextConfig
