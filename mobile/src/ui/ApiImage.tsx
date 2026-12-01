import { useEffect, useState } from "react";
import { Image, type ImageProps, type ImageURISource } from "react-native";

import { mediaSource } from "@/shared/api";

// An image source for a URL of the API's (mediaSource): the local backend's file, or the server's
// with the owner's token (the browser sends the session cookie for /api URLs; a phone sends the
// Bearer token). Other URLs (YouTube's stills) as they are.
export function useApiSource(uri: string | null): ImageURISource | null {
  const [source, setSource] = useState<ImageURISource | null>(null);
  useEffect(() => {
    let current = true;
    if (!uri) return setSource(null);
    // One the local backend has no file for is given as it is, so the <Image> fails (its onError).
    void mediaSource(uri).then(
      (source) => current && setSource(source),
      () => current && setSource({ uri }),
    );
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
