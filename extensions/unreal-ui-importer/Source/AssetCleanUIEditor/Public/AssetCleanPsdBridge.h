#pragma once

#include "CoreMinimal.h"
#include "Dom/JsonObject.h"

class ASSETCLEANUIEDITOR_API FAssetCleanPsdBridge
{
public:
	/** Absolute path to Resources/Bridge inside the AssetCleanUI plugin. */
	static FString GetBridgeDir();

	/** Absolute path to Resources/Bridge/psd-bridge.cjs. */
	static FString GetBridgeScriptPath();

	/** Absolute path to Resources/Bridge/docs. */
	static FString GetDocsDir();

	/** Finds local Node.js executable (ASSETCLEAN_NODE_EXE -> PATH -> standard install paths). */
	static FString FindNodeExecutable(FString& OutError);

	/** Executes bundled psd-bridge.cjs with UTF-8 JSON output via temporary --out file. */
	static TSharedPtr<FJsonObject> RunBridge(const TArray<FString>& Args, FString& OutError);

	/** Safely extracts a .zip archive into DestDir with zip-slip protection (zero Node dependency on Windows). */
	static bool ExtractZipSafe(const FString& ZipPath, const FString& DestDir, FString& OutError);

	/** JSON serialization helper (UTF-8 without BOM). */
	static FString SerializeJson(const TSharedRef<FJsonObject>& Obj, bool bPretty = false);

	/** JSON object parser helper. */
	static TSharedPtr<FJsonObject> ParseJsonObject(const FString& JsonText, FString& OutError);

	/** Computes lowercase 64-char SHA-256 hex digest of a file on disk. */
	static bool ComputeFileSha256(const FString& FilePath, FString& OutHash);
};
