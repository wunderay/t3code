import { useAtomValue } from "@effect/atom-react";
import { savedPageUrl } from "@t3tools/client-runtime/state/assets";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT } from "gt-react-native";
import { useRef, useState } from "react";
import { View } from "react-native";
import { WebView } from "react-native-webview";
import { SafeAreaView } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../components/ui/AppText";
import { FilePreviewLoading } from "./FilePreviewFeedback";
import { LoadingStrip } from "../../components/ui/LoadingStrip";
import { PdfPreview } from "../../components/PdfPreview";
import { ControlPill } from "../../components/ui/ControlPill";
import { useHardwareBack } from "../../lib/backHandler";
import { localPageAtom } from "../../lib/localPage";
import { tryOpenWebLink } from "../../lib/openExternalUrl";
import { useCutWebViewLoad } from "../../lib/useCutWebViewLoad";
import { isPdfPreviewUri } from "../../lib/pdfPreview";
import { webViewDecelerationRate } from "../../lib/webViewDecelerationRate";
import { useContentTopInset, useUnadjustedBottomInset } from "../../components/ui/useBarInset";

interface LoadHandlers {
  readonly onLoad?: (() => void) | undefined;
  readonly onLoadError?: (() => void) | undefined;
}

export function WorkspaceFileWebPreview(props: LoadHandlers & { readonly uri: string | null }) {
  const gt = useGT();
  if (props.uri === null) {
    return <FilePreviewLoading message={gt`Preparing preview...`} background="card" />;
  }
  if (props.uri.startsWith("file:") && !isPdfPreviewUri(props.uri)) {
    return <LocalHtmlPreview key={props.uri} {...props} uri={props.uri} />;
  }
  return <DocumentWebPreview key={props.uri} {...props} uri={props.uri} />;
}

function LocalHtmlPreview(props: LoadHandlers & { readonly uri: string }) {
  const gt = useGT();
  const html = useAtomValue(localPageAtom(props.uri));
  if (AsyncResult.isInitial(html)) {
    return <FilePreviewLoading message={gt`Preparing preview...`} background="card" />;
  }
  return <DocumentWebPreview {...props} html={AsyncResult.getOrElse(html, () => null)} />;
}

function isOtherSiteWebLink(url: string, documentUri: string): boolean {
  try {
    const target = new URL(url);
    return /^https?:$/.test(target.protocol) && target.origin !== new URL(documentUri).origin;
  } catch {
    return false;
  }
}

function DocumentWebPreview(
  props: LoadHandlers & { readonly uri: string; readonly html?: string | null },
) {
  const headerInset = useContentTopInset();
  const bottomInset = useUnadjustedBottomInset();
  const gt = useGT();
  const [loadProgress, setLoadProgress] = useState(0);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [linkedPdf, setLinkedPdf] = useState<string | null>(null);
  const pageUrl = props.html == null ? props.uri : savedPageUrl(props.uri);
  // Android ends a load that failed as well.
  const failed = useRef(false);
  const handleLoadError = (url: string, description?: string) => {
    failed.current = true;
    setLoadProgress(0);
    setLoadError(description || gt`The file could not be rendered.`);
    // A page linked from the file can fail too, and must not reload the file.
    if (!url || url.split("#", 1)[0] === pageUrl.split("#", 1)[0]) props.onLoadError?.();
  };
  const cutLoad = useCutWebViewLoad(handleLoadError);

  useHardwareBack(linkedPdf !== null, () => {
    setLinkedPdf(null);
    return true;
  });

  if (isPdfPreviewUri(props.uri)) {
    return (
      <View className="flex-1" style={{ paddingTop: headerInset }}>
        <View className="flex-1 bg-card" style={{ paddingBottom: bottomInset }}>
          <PdfPreview uri={props.uri} />
        </View>
      </View>
    );
  }

  return (
    <View className="relative flex-1 bg-card">
      {linkedPdf ? (
        <View className="flex-1" style={{ paddingTop: headerInset }}>
          <PdfPreview key={linkedPdf} uri={linkedPdf} />
          <SafeAreaView edges={["bottom"]} className="border-t border-border px-4 py-2">
            <ControlPill
              label={gt`Back to document`}
              variant="pill"
              onPress={() => setLinkedPdf(null)}
            />
          </SafeAreaView>
        </View>
      ) : null}
      <View
        className="flex-1"
        style={linkedPdf ? { display: "none" } : { paddingBottom: bottomInset }}
      >
        <WebView
          source={props.html == null ? { uri: pageUrl } : { html: props.html, baseUrl: pageUrl }}
          // react-native-webview defaults to "never", which starts the page under the header.
          contentInsetAdjustmentBehavior="automatic"
          decelerationRate={webViewDecelerationRate}
          originWhitelist={["*"]}
          allowsBackForwardNavigationGestures
          allowsFullscreenVideo
          allowsInlineMediaPlayback
          setSupportMultipleWindows={false}
          onShouldStartLoadWithRequest={(request) => {
            if (request.isTopFrame !== false && isPdfPreviewUri(request.url)) {
              setLinkedPdf(request.url);
              return false;
            }
            if (request.isTopFrame !== false && isOtherSiteWebLink(request.url, pageUrl)) {
              void tryOpenWebLink(request.url, "file-preview");
              return false;
            }
            return true;
          }}
          startInLoadingState
          onLoadProgress={(event) => {
            cutLoad.handleLoadProgress(event);
            setLoadProgress(event.nativeEvent.progress);
          }}
          onLoadStart={() => {
            cutLoad.handleLoadStart();
            failed.current = false;
            setLoadProgress(0.05);
            setLoadError(null);
          }}
          onLoad={(event) => {
            if (!event.nativeEvent.loading && !failed.current) props.onLoad?.();
          }}
          onLoadEnd={() => {
            cutLoad.handleLoadEnd();
            setLoadProgress(0);
          }}
          onError={(event) => handleLoadError(event.nativeEvent.url, event.nativeEvent.description)}
          onHttpError={(event) => handleLoadError(event.nativeEvent.url)}
          renderLoading={() => (
            <View className="absolute inset-0 items-center justify-center bg-card">
              <AppActivityIndicator />
            </View>
          )}
          style={{ flex: 1, backgroundColor: "transparent" }}
        />
        <View pointerEvents="box-none" className="absolute inset-x-0" style={{ top: headerInset }}>
          {loadProgress > 0 && loadProgress < 1 ? <LoadingStrip progress={loadProgress} /> : null}
          {loadError ? (
            <View className="border-b border-border bg-card px-4 py-2">
              <Text className="text-xs font-t3-bold text-foreground">
                <T>Preview failed</T>
              </Text>
              <Text className="mt-0.5 text-xs leading-snug text-foreground-muted">{loadError}</Text>
            </View>
          ) : null}
        </View>
      </View>
    </View>
  );
}
