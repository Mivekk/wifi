import type { NextConfig } from "next"

const nextConfig: NextConfig = {
  // serialport ładuje natywny moduł, więc nie może być bundlowany.
  serverExternalPackages: ["serialport"],
  // znaczek narzędzi deweloperskich zasłaniał HUD widoku 3D (błędy kompilacji Next i tak pokazuje)
  devIndicators: false,
}

export default nextConfig
