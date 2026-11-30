import { useEffect, useState } from "react";
import { Image, type ImageProps, type ImageURISource } from "react-native";

import { apiBase, authToken } from "@/shared/api";

// An image source that the API serves with the owner's token: the browser sends the session
// cookie for /api URLs; a phone sends the Bearer token. Other URLs (YouTube's stills) as they are.
export function useApiSource(uri: string | null): ImageURISource | null {
  const [source, setSource] = useState<ImageURISource | null>(null);
  useEffect(() => {
    let current = true;
    if (!uri) return setSource(null);
    let ours = false;
    try {
      ours = uri.startsWith(apiBase());
    } catch {
      ours = false;
    }
    if (!ours) return setSource({ uri });
    void authToken().then((token) => current && setSource({ uri, headers: token ? { Authorization: `Bearer ${token}` } : undefined }));
    return () => {
      current = false;
    };
  }, [uri]);
  return source;
}

export function ApiImage({ uri, ...props }: Omit<ImageProps, "source"> & { uri: string | null }) {
  const source = useApiSource(uri);
  return source ? <Image {...props} source={source} /> : null;
}
