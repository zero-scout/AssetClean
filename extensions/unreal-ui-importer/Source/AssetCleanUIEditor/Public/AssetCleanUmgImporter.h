#pragma once

#include "CoreMinimal.h"
#include "Dom/JsonObject.h"

class UTexture2D;

struct ASSETCLEANUIEDITOR_API FAssetCleanPsdOptions
{
	FString ProjectName;
	bool bKeepHidden = false;
	FString RulesFile;
	bool bUseRulesFile = true;
	TSharedPtr<FJsonObject> LayerNames;
	int32 LayerLimit = 300;
};

class ASSETCLEANUIEDITOR_API FAssetCleanUmgImporter
{
public:
	/** Preview PSD hierarchy & naming without modifying Unreal assets. */
	static TSharedPtr<FJsonObject> PreviewPsd(const FString& PsdPath, const FAssetCleanPsdOptions& Options, FString& OutError);

	/** Convert PSD via bundled psd-bridge.cjs and import/update UMG WidgetBlueprint. */
	static TSharedPtr<FJsonObject> ImportPsd(const FString& PsdPath, const FAssetCleanPsdOptions& Options, FString& OutError);

	/** Import or incrementally update a UMG WidgetBlueprint from an AssetClean folder or .zip package. */
	static TSharedPtr<FJsonObject> ImportPackage(const FString& PackageDirOrZip, FString& OutError);

	/** Export an existing UWidgetBlueprint back to umg-spec.json + Textures/*.png for AssetClean Studio. */
	static TSharedPtr<FJsonObject> ExportWidgetToStudio(const FString& WidgetAssetPath, const FString& OutputDir, FString& OutError);

	/** Exports a UTexture2D editor source mip to a PNG file on disk (used by Export & Reskin). */
	static bool ExportTextureToPngFile(UTexture2D* Texture, const FString& OutPngPath, int32& OutWidth, int32& OutHeight, FString& OutError);

	/** Imports or replaces a UTexture2D in-place keeping its Unreal package path and references intact. */
	static UTexture2D* ImportOrReplaceUiTexture(const FString& SourcePngPath, const FString& DestinationPackagePath, const FString& AssetName, FString& OutError);
};
