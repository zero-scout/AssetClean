#pragma once

#include "CoreMinimal.h"
#include "Engine/DataAsset.h"
#include "AssetCleanManifestData.generated.h"

USTRUCT(BlueprintType)
struct ASSETCLEANUIRUNTIME_API FAssetCleanSliceMargins
{
	GENERATED_BODY()

	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "AssetClean")
	int32 Top = 0;

	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "AssetClean")
	int32 Right = 0;

	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "AssetClean")
	int32 Bottom = 0;

	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "AssetClean")
	int32 Left = 0;

	bool HasAnySlice() const
	{
		return Top > 0 || Right > 0 || Bottom > 0 || Left > 0;
	}
};

USTRUCT(BlueprintType)
struct ASSETCLEANUIRUNTIME_API FAssetCleanNodeRecord
{
	GENERATED_BODY()

	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "AssetClean")
	FString NodeId;

	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "AssetClean")
	FName WidgetName = NAME_None;

	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "AssetClean")
	FString OriginalName;

	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "AssetClean")
	FString Kind;

	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "AssetClean")
	FString AssetId;

	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "AssetClean")
	FName AuxContentCanvasName = NAME_None;

	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "AssetClean")
	FName AuxLabelName = NAME_None;
};

USTRUCT(BlueprintType)
struct ASSETCLEANUIRUNTIME_API FAssetCleanAssetRecord
{
	GENERATED_BODY()

	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "AssetClean")
	FString AssetId;

	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "AssetClean")
	FString FileName;

	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "AssetClean")
	FString RelativePath;

	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "AssetClean")
	FString TexturePackagePath;

	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "AssetClean")
	FString ContentHash;

	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "AssetClean")
	int32 Width = 0;

	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "AssetClean")
	int32 Height = 0;

	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "AssetClean")
	bool bHasSlice = false;

	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "AssetClean")
	FAssetCleanSliceMargins Slice;
};

/**
 * Persists AssetClean node-to-UWidget identity mappings, managed widget names,
 * texture SHA-256 hashes, and exact pixel 9-slice insets beside each imported UWidgetBlueprint.
 */
UCLASS(BlueprintType)
class ASSETCLEANUIRUNTIME_API UAssetCleanManifestData : public UDataAsset
{
	GENERATED_BODY()

public:
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "AssetClean")
	FString ProjectName;

	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "AssetClean")
	FString WidgetBlueprintPath;

	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "AssetClean")
	FIntPoint CanvasSize = FIntPoint(1280, 720);

	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "AssetClean")
	FString BackgroundColor = TEXT("#1f2937");

	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "AssetClean")
	TArray<FAssetCleanNodeRecord> Nodes;

	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "AssetClean")
	TArray<FAssetCleanAssetRecord> Assets;

	const FAssetCleanNodeRecord* FindNodeById(const FString& InNodeId) const
	{
		for (const FAssetCleanNodeRecord& Rec : Nodes)
		{
			if (Rec.NodeId == InNodeId)
			{
				return &Rec;
			}
		}
		return nullptr;
	}

	bool IsManagedWidgetName(const FName InWidgetName) const
	{
		if (InWidgetName.IsNone())
		{
			return false;
		}
		for (const FAssetCleanNodeRecord& Rec : Nodes)
		{
			if (Rec.WidgetName == InWidgetName || Rec.AuxContentCanvasName == InWidgetName || Rec.AuxLabelName == InWidgetName)
			{
				return true;
			}
		}
		return false;
	}

	const FAssetCleanAssetRecord* FindAssetById(const FString& InAssetId) const
	{
		for (const FAssetCleanAssetRecord& Rec : Assets)
		{
			if (Rec.AssetId == InAssetId)
			{
				return &Rec;
			}
		}
		return nullptr;
	}

	const FAssetCleanAssetRecord* FindAssetByTexturePath(const FString& InPackagePath) const
	{
		for (const FAssetCleanAssetRecord& Rec : Assets)
		{
			if (Rec.TexturePackagePath.Equals(InPackagePath, ESearchCase::IgnoreCase))
			{
				return &Rec;
			}
		}
		return nullptr;
	}
};
