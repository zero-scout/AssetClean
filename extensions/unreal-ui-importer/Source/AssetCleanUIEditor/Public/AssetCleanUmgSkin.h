#pragma once

#include "CoreMinimal.h"
#include "Dom/JsonObject.h"

class ASSETCLEANUIEDITOR_API FAssetCleanUmgSkin
{
public:
	/** Export an existing UWidgetBlueprint into a layered reskin folder (template.json + images/ + .psd). */
	static TSharedPtr<FJsonObject> ExportSkinPsd(const FString& WidgetAssetPath, const FString& OutputParentDir, FString& OutError);

	/** Inspect which UTexture2D assets and other WidgetBlueprints a modified reskin PSD or .zip affects. */
	static TSharedPtr<FJsonObject> CheckSkinPsd(const FString& PsdOrZipPath, FString& OutError);

	/** Back up current textures and re-import modified PNGs in-place preserving all Unreal asset references. */
	static TSharedPtr<FJsonObject> ApplySkinPsd(const FString& PsdOrZipPath, FString& OutError);
};
