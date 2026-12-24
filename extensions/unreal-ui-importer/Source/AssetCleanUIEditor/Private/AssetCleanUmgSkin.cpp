#include "AssetCleanUmgSkin.h"
#include "AssetCleanCoreMath.h"
#include "AssetCleanPsdBridge.h"
#include "AssetCleanUmgImporter.h"

#include "AssetRegistry/AssetRegistryModule.h"
#include "Blueprint/UserWidget.h"
#include "Blueprint/WidgetTree.h"
#include "Components/Button.h"
#include "Components/CanvasPanelSlot.h"
#include "Components/Image.h"
#include "Components/PanelWidget.h"
#include "Components/TextBlock.h"
#include "Engine/Texture2D.h"
#include "HAL/FileManager.h"
#include "Misc/DateTime.h"
#include "Misc/FileHelper.h"
#include "Misc/Guid.h"
#include "Misc/Paths.h"
#include "Modules/ModuleManager.h"
#include "WidgetBlueprint.h"

namespace
{
struct FSkinWalkContext
{
	int32 CanvasW = 1280;
	int32 CanvasH = 720;
	FString ImagesDir;
	TMap<FString, TSharedPtr<FJsonObject>> ImagesByPkgPath;
	TArray<TSharedPtr<FJsonValue>> NodesList;
};

FString MakeTextureKey(const FString& TexPkgPath)
{
	FTCHARToUTF8 Utf8(*TexPkgPath.ToLower());
	const std::string Hex = AssetCleanCore::Sha256Hex(reinterpret_cast<const uint8_t*>(Utf8.Get()), static_cast<size_t>(Utf8.Length()));
	return UTF8_TO_TCHAR(Hex.substr(0, 32).c_str());
}

void WalkWidgetForSkin(
	UWidget* Widget,
	const FVector2D& ParentAbs,
	int32 Depth,
	const FString& Prefix,
	FSkinWalkContext& Ctx)
{
	if (!Widget)
	{
		return;
	}

	double LocalX = 0.0, LocalY = 0.0, W = Depth == 0 ? Ctx.CanvasW : 100.0, H = Depth == 0 ? Ctx.CanvasH : 100.0;
	if (Depth > 0)
	{
		if (UCanvasPanelSlot* Slot = Cast<UCanvasPanelSlot>(Widget->Slot))
		{
			const FVector2D Pos = Slot->GetPosition();
			const FVector2D Size = Slot->GetSize();
			LocalX = Pos.X;
			LocalY = Pos.Y;
			W = FMath::Max(1.0, static_cast<double>(Size.X));
			H = FMath::Max(1.0, static_cast<double>(Size.Y));
		}
	}

	const double AbsX = Depth == 0 ? 0.0 : ParentAbs.X + LocalX;
	const double AbsY = Depth == 0 ? 0.0 : ParentAbs.Y + LocalY;
	const FString BasePath = Prefix.IsEmpty() ? Widget->GetName() : (Prefix + TEXT("/") + Widget->GetName());
	UPanelWidget* Panel = Cast<UPanelWidget>(Widget);
	const bool bHasChildren = (Panel != nullptr && Panel->GetChildrenCount() > 0);

	TSharedRef<FJsonObject> NodeEntry = MakeShared<FJsonObject>();
	NodeEntry->SetStringField(TEXT("layerPath"), bHasChildren ? (BasePath + TEXT("/") + Widget->GetName()) : BasePath);
	NodeEntry->SetStringField(TEXT("name"), Widget->GetName());
	NodeEntry->SetStringField(TEXT("fileId"), Widget->GetFName().ToString());
	NodeEntry->SetNumberField(TEXT("depth"), Depth);
	NodeEntry->SetBoolField(TEXT("hasChildren"), bHasChildren);
	NodeEntry->SetBoolField(TEXT("active"), Widget->GetVisibility() != ESlateVisibility::Collapsed && Widget->GetVisibility() != ESlateVisibility::Hidden);
	NodeEntry->SetNumberField(TEXT("opacity"), Widget->GetRenderOpacity());

	TSharedRef<FJsonObject> RectObj = MakeShared<FJsonObject>();
	RectObj->SetNumberField(TEXT("x"), FMath::RoundToInt(AbsX));
	RectObj->SetNumberField(TEXT("y"), FMath::RoundToInt(AbsY));
	RectObj->SetNumberField(TEXT("width"), FMath::Max(1, FMath::RoundToInt(W)));
	RectObj->SetNumberField(TEXT("height"), FMath::Max(1, FMath::RoundToInt(H)));
	NodeEntry->SetObjectField(TEXT("rect"), RectObj);

	auto AttachBrush = [&](const FSlateBrush& Brush, const FLinearColor& TintColor) {
		UTexture2D* Tex = Cast<UTexture2D>(Brush.GetResourceObject());
		if (!Tex) return;
		const FString TexPkgPath = Tex->GetOutermost()->GetName();
		const FString TexKey = MakeTextureKey(TexPkgPath);
		const FString RelImg = TEXT("images/") + TexKey + TEXT(".png");
		const FString OutPng = FPaths::Combine(Ctx.ImagesDir, TexKey + TEXT(".png"));

		int32 TexW = Tex->GetSizeX();
		int32 TexH = Tex->GetSizeY();
		if (!Ctx.ImagesByPkgPath.Contains(TexPkgPath))
		{
			FString ExportErr;
			if (FAssetCleanUmgImporter::ExportTextureToPngFile(Tex, OutPng, TexW, TexH, ExportErr))
			{
				TSharedRef<FJsonObject> ImgObj = MakeShared<FJsonObject>();
				ImgObj->SetStringField(TEXT("uuid"), TexPkgPath);
				ImgObj->SetStringField(TEXT("url"), TexPkgPath);
				ImgObj->SetStringField(TEXT("file"), RelImg);
				ImgObj->SetNumberField(TEXT("width"), TexW);
				ImgObj->SetNumberField(TEXT("height"), TexH);
				ImgObj->SetStringField(TEXT("ext"), TEXT(".png"));
				Ctx.ImagesByPkgPath.Add(TexPkgPath, ImgObj);
			}
		}

		AssetCleanCore::FPixelSlice PixelSlice{};
		if (Brush.DrawAs == ESlateBrushDrawType::Box)
		{
			AssetCleanCore::FNormalizedMargin NM{ Brush.Margin.Left, Brush.Margin.Top, Brush.Margin.Right, Brush.Margin.Bottom };
			PixelSlice = AssetCleanCore::DenormalizeNineSliceMargin(NM, TexW, TexH);
		}

		TSharedRef<FJsonObject> SpriteObj = MakeShared<FJsonObject>();
		SpriteObj->SetStringField(TEXT("frameUuid"), TexPkgPath);
		SpriteObj->SetStringField(TEXT("imageUuid"), TexPkgPath);
		SpriteObj->SetStringField(TEXT("frameName"), Tex->GetName());

		TSharedRef<FJsonObject> SRect = MakeShared<FJsonObject>();
		SRect->SetNumberField(TEXT("x"), 0);
		SRect->SetNumberField(TEXT("y"), 0);
		SRect->SetNumberField(TEXT("width"), TexW);
		SRect->SetNumberField(TEXT("height"), TexH);
		SpriteObj->SetObjectField(TEXT("rect"), SRect);
		SpriteObj->SetBoolField(TEXT("rotated"), false);

		TSharedRef<FJsonObject> OrigSize = MakeShared<FJsonObject>();
		OrigSize->SetNumberField(TEXT("width"), TexW);
		OrigSize->SetNumberField(TEXT("height"), TexH);
		SpriteObj->SetObjectField(TEXT("originalSize"), OrigSize);

		TSharedRef<FJsonObject> Offset = MakeShared<FJsonObject>();
		Offset->SetNumberField(TEXT("x"), 0);
		Offset->SetNumberField(TEXT("y"), 0);
		SpriteObj->SetObjectField(TEXT("offset"), Offset);

		TSharedRef<FJsonObject> Insets = MakeShared<FJsonObject>();
		Insets->SetNumberField(TEXT("top"), PixelSlice.Top);
		Insets->SetNumberField(TEXT("right"), PixelSlice.Right);
		Insets->SetNumberField(TEXT("bottom"), PixelSlice.Bottom);
		Insets->SetNumberField(TEXT("left"), PixelSlice.Left);
		SpriteObj->SetObjectField(TEXT("insets"), Insets);

		SpriteObj->SetStringField(TEXT("type"), Brush.DrawAs == ESlateBrushDrawType::Box ? TEXT("sliced") : TEXT("simple"));
		SpriteObj->SetBoolField(TEXT("trim"), false);
		AssetCleanCore::FLinearColorData Lc{ TintColor.R, TintColor.G, TintColor.B, TintColor.A };
		SpriteObj->SetStringField(TEXT("color"), UTF8_TO_TCHAR(AssetCleanCore::LinearColorToHex(Lc).c_str()));

		NodeEntry->SetObjectField(TEXT("sprite"), SpriteObj);
	};

	if (UImage* Img = Cast<UImage>(Widget))
	{
		AttachBrush(Img->GetBrush(), Img->GetColorAndOpacity());
	}
	else if (UButton* Btn = Cast<UButton>(Widget))
	{
		AttachBrush(Btn->GetStyle().Normal, FLinearColor::White);
	}
	else if (UTextBlock* Txt = Cast<UTextBlock>(Widget))
	{
		TSharedRef<FJsonObject> Lbl = MakeShared<FJsonObject>();
		Lbl->SetStringField(TEXT("text"), Txt->GetText().ToString());
		Lbl->SetNumberField(TEXT("fontSize"), Txt->GetFont().Size);
		const FLinearColor C = Txt->GetColorAndOpacity().GetSpecifiedColor();
		AssetCleanCore::FLinearColorData Lc{ C.R, C.G, C.B, C.A };
		Lbl->SetStringField(TEXT("color"), UTF8_TO_TCHAR(AssetCleanCore::LinearColorToHex(Lc).c_str()));
		Lbl->SetStringField(TEXT("align"), TEXT("center"));
		NodeEntry->SetObjectField(TEXT("label"), Lbl);
	}

	Ctx.NodesList.Add(MakeShared<FJsonValueObject>(NodeEntry));

	if (Panel)
	{
		for (int32 i = 0; i < Panel->GetChildrenCount(); ++i)
		{
			WalkWidgetForSkin(Panel->GetChildAt(i), FVector2D(AbsX, AbsY), Depth + 1, BasePath, Ctx);
		}
	}
}

bool ValidateUnrealSkinManifest(const TSharedPtr<FJsonObject>& Manifest, FString& OutError)
{
	if (!Manifest.IsValid())
	{
		OutError = TEXT("skin.json 不是有效的 JSON 对象");
		return false;
	}
	FString Format;
	double Version = 0.0;
	const TArray<TSharedPtr<FJsonValue>>* ImagesPtr = nullptr;
	if (!Manifest->TryGetStringField(TEXT("format"), Format)
		|| Format != TEXT("cocos-ui-studio/skin-package")
		|| !Manifest->TryGetNumberField(TEXT("version"), Version)
		|| static_cast<int32>(Version) != 1
		|| !Manifest->TryGetArrayField(TEXT("images"), ImagesPtr)
		|| !ImagesPtr)
	{
		OutError = TEXT("不是受支持的换皮包格式（需为 cocos-ui-studio/skin-package v1）");
		return false;
	}
	return true;
}

bool IsSafeSkinImageRel(const FString& SkinDir, const FString& RelFile, FString& OutFullSrc)
{
	FString Norm = RelFile.Replace(TEXT("\\"), TEXT("/")).TrimStartAndEnd();
	if (!Norm.StartsWith(TEXT("images/")) || Norm.Contains(TEXT("..")) || Norm.Contains(TEXT(":")) || !Norm.EndsWith(TEXT(".png"), ESearchCase::IgnoreCase))
	{
		return false;
	}
	TArray<FString> Parts;
	Norm.ParseIntoArray(Parts, TEXT("/"), false);
	if (Parts.Num() != 2 || Parts[1].IsEmpty() || Parts[1].StartsWith(TEXT(".")))
	{
		return false;
	}
	FString FullRoot = FPaths::ConvertRelativePathToFull(SkinDir);
	FPaths::NormalizeDirectoryName(FullRoot);
	FString Candidate = FPaths::ConvertRelativePathToFull(FPaths::Combine(FullRoot, Norm));
	FPaths::NormalizeFilename(Candidate);
	if (!FPaths::IsUnderDirectory(Candidate, FullRoot))
	{
		return false;
	}
	OutFullSrc = Candidate;
	return true;
}

TSharedPtr<FJsonObject> PackOrExtractSkinInput(const FString& InputPath, const FString& OutDir, FString& OutError)
{
	const FString Resolved = FPaths::ConvertRelativePathToFull(InputPath);
	if (!FPaths::FileExists(Resolved))
	{
		OutError = FString::Printf(TEXT("找不到换皮文件：%s"), *Resolved);
		return nullptr;
	}

	if (Resolved.EndsWith(TEXT(".zip"), ESearchCase::IgnoreCase))
	{
		if (!FAssetCleanPsdBridge::ExtractZipSafe(Resolved, OutDir, OutError))
		{
			return nullptr;
		}
		FString SkinJson = FPaths::Combine(OutDir, TEXT("skin.json"));
		FString SkinDir = OutDir;
		if (!FPaths::FileExists(SkinJson))
		{
			TArray<FString> Found;
			IFileManager::Get().FindFilesRecursive(Found, *OutDir, TEXT("skin.json"), true, false);
			if (Found.Num() > 0)
			{
				SkinJson = Found[0];
				SkinDir = FPaths::GetPath(SkinJson);
			}
		}
		if (!FPaths::FileExists(SkinJson))
		{
			OutError = TEXT("换皮 .zip 中缺少 skin.json");
			return nullptr;
		}
		FString JsonText;
		FFileHelper::LoadFileToString(JsonText, *SkinJson);
		TSharedPtr<FJsonObject> Manifest = FAssetCleanPsdBridge::ParseJsonObject(JsonText, OutError);
		if (!ValidateUnrealSkinManifest(Manifest, OutError))
		{
			return nullptr;
		}
		TSharedRef<FJsonObject> Result = MakeShared<FJsonObject>();
		Result->SetStringField(TEXT("skinDir"), SkinDir);
		Result->SetObjectField(TEXT("manifest"), Manifest);
		return Result;
	}

	TSharedPtr<FJsonObject> BridgeOut = FAssetCleanPsdBridge::RunBridge({ TEXT("pack-skin"), TEXT("--input"), Resolved, TEXT("--out-dir"), OutDir }, OutError);
	if (!BridgeOut.IsValid())
	{
		return nullptr;
	}
	const TSharedPtr<FJsonObject>* BridgeManifestPtr = nullptr;
	if (!BridgeOut->TryGetObjectField(TEXT("manifest"), BridgeManifestPtr) || !BridgeManifestPtr || !ValidateUnrealSkinManifest(*BridgeManifestPtr, OutError))
	{
		return nullptr;
	}
	return BridgeOut;
}

} // namespace

TSharedPtr<FJsonObject> FAssetCleanUmgSkin::ExportSkinPsd(
	const FString& WidgetAssetPath,
	const FString& OutputParentDir,
	FString& OutError)
{
	FString ObjPath = WidgetAssetPath.TrimStartAndEnd();
	if (!ObjPath.Contains(TEXT(".")))
	{
		ObjPath = FString::Printf(TEXT("%s.%s"), *ObjPath, *FPaths::GetBaseFilename(ObjPath));
	}

	UWidgetBlueprint* WidgetBP = LoadObject<UWidgetBlueprint>(nullptr, *ObjPath);
	if (!WidgetBP || !WidgetBP->WidgetTree || !WidgetBP->WidgetTree->RootWidget)
	{
		OutError = FString::Printf(TEXT("找不到 Unreal UMG WidgetBlueprint：%s"), *WidgetAssetPath);
		return nullptr;
	}

	const FString PkgPath = WidgetBP->GetOutermost()->GetName();
	const FString WidgetName = WidgetBP->GetName();
	const FString ParentDir = OutputParentDir.IsEmpty()
		? FPaths::ConvertRelativePathToFull(FPaths::Combine(FPaths::ProjectDir(), TEXT("Skin")))
		: FPaths::ConvertRelativePathToFull(OutputParentDir);
	IFileManager::Get().MakeDirectory(*ParentDir, true);

	FString TemplateDir = FPaths::Combine(ParentDir, WidgetName + TEXT("_换皮"));
	int32 Suffix = 2;
	while (FPaths::DirectoryExists(TemplateDir))
	{
		TemplateDir = FPaths::Combine(ParentDir, FString::Printf(TEXT("%s_换皮_%d"), *WidgetName, Suffix++));
	}
	const FString ImagesDir = FPaths::Combine(TemplateDir, TEXT("images"));
	IFileManager::Get().MakeDirectory(*ImagesDir, true);

	FSkinWalkContext Ctx;
	Ctx.ImagesDir = ImagesDir;
#if WITH_EDITORONLY_DATA
	if (WidgetBP->GeneratedClass)
	{
		if (UUserWidget* CDO = Cast<UUserWidget>(WidgetBP->GeneratedClass->GetDefaultObject()))
		{
			if (CDO->DesignTimeSize.X > 1.f && CDO->DesignTimeSize.Y > 1.f)
			{
				Ctx.CanvasW = FMath::RoundToInt(CDO->DesignTimeSize.X);
				Ctx.CanvasH = FMath::RoundToInt(CDO->DesignTimeSize.Y);
			}
		}
	}
#endif

	WalkWidgetForSkin(WidgetBP->WidgetTree->RootWidget, FVector2D::ZeroVector, 0, TEXT(""), Ctx);

	TArray<TSharedPtr<FJsonValue>> ImagesArr;
	for (const TPair<FString, TSharedPtr<FJsonObject>>& Pair : Ctx.ImagesByPkgPath)
	{
		ImagesArr.Add(MakeShared<FJsonValueObject>(Pair.Value));
	}

	TSharedRef<FJsonObject> PrefabObj = MakeShared<FJsonObject>();
	PrefabObj->SetStringField(TEXT("url"), PkgPath);
	PrefabObj->SetStringField(TEXT("uuid"), PkgPath);
	PrefabObj->SetStringField(TEXT("name"), WidgetName);

	TSharedRef<FJsonObject> CanvasObj = MakeShared<FJsonObject>();
	CanvasObj->SetNumberField(TEXT("width"), Ctx.CanvasW);
	CanvasObj->SetNumberField(TEXT("height"), Ctx.CanvasH);

	TSharedRef<FJsonObject> TemplateObj = MakeShared<FJsonObject>();
	TemplateObj->SetStringField(TEXT("format"), TEXT("cocos-ui-studio/skin-template"));
	TemplateObj->SetNumberField(TEXT("version"), 1);
	TemplateObj->SetObjectField(TEXT("prefab"), PrefabObj);
	TemplateObj->SetObjectField(TEXT("canvas"), CanvasObj);
	TemplateObj->SetArrayField(TEXT("images"), ImagesArr);
	TemplateObj->SetArrayField(TEXT("nodes"), Ctx.NodesList);

	FFileHelper::SaveStringToFile(
		FAssetCleanPsdBridge::SerializeJson(TemplateObj, true) + TEXT("\n"),
		*FPaths::Combine(TemplateDir, TEXT("template.json")),
		FFileHelper::EEncodingOptions::ForceUTF8WithoutBOM);

	const FString OutPsd = FPaths::Combine(TemplateDir, WidgetName + TEXT(".psd"));
	TSharedPtr<FJsonObject> BridgeRes = FAssetCleanPsdBridge::RunBridge(
		{ TEXT("write-skin-psd"), TEXT("--template-dir"), TemplateDir, TEXT("--out-psd"), OutPsd },
		OutError);

	TSharedRef<FJsonObject> Report = MakeShared<FJsonObject>();
	Report->SetObjectField(TEXT("prefab"), PrefabObj);
	Report->SetObjectField(TEXT("canvas"), CanvasObj);
	Report->SetStringField(TEXT("templateDir"), TemplateDir);
	Report->SetNumberField(TEXT("images"), ImagesArr.Num());
	Report->SetNumberField(TEXT("spriteNodes"), Ctx.NodesList.Num());

	if (BridgeRes.IsValid())
	{
		FString PsdRes;
		BridgeRes->TryGetStringField(TEXT("psdPath"), PsdRes);
		Report->SetStringField(TEXT("psdPath"), PsdRes.IsEmpty() ? OutPsd : PsdRes);
		const TArray<TSharedPtr<FJsonValue>>* WarnPtr = nullptr;
		if (BridgeRes->TryGetArrayField(TEXT("warnings"), WarnPtr) && WarnPtr)
		{
			Report->SetArrayField(TEXT("warnings"), *WarnPtr);
		}
	}
	else
	{
		// Still succeed with template.json + images/ so web canvas reskin works even without Node.js
		Report->SetStringField(TEXT("psdPath"), TEXT(""));
		TArray<TSharedPtr<FJsonValue>> WarnArr;
		WarnArr.Add(MakeShared<FJsonValueString>(TEXT("已导出 template.json 与 images/（未生成 .psd：") + OutError + TEXT("）")));
		Report->SetArrayField(TEXT("warnings"), WarnArr);
		OutError.Empty();
	}
	return Report;
}

TSharedPtr<FJsonObject> FAssetCleanUmgSkin::CheckSkinPsd(const FString& PsdOrZipPath, FString& OutError)
{
	const FString TempDir = FPaths::Combine(
		FPaths::ProjectSavedDir(),
		TEXT("AssetClean"),
		TEXT("Temp"),
		FString::Printf(TEXT("skincheck-%s"), *FGuid::NewGuid().ToString(EGuidFormats::Digits)));
	IFileManager::Get().MakeDirectory(*TempDir, true);

	TSharedPtr<FJsonObject> Packed = PackOrExtractSkinInput(PsdOrZipPath, TempDir, OutError);
	if (!Packed.IsValid())
	{
		IFileManager::Get().DeleteDirectory(*TempDir, false, true);
		return nullptr;
	}

	const TSharedPtr<FJsonObject>* ManifestPtr = nullptr;
	TSharedPtr<FJsonObject> Manifest = (Packed->TryGetObjectField(TEXT("manifest"), ManifestPtr) && ManifestPtr)
		? *ManifestPtr
		: MakeShared<FJsonObject>();

	const TSharedPtr<FJsonObject>* PrefabPtr = nullptr;
	TSharedPtr<FJsonObject> PrefabObj = (Manifest->TryGetObjectField(TEXT("prefab"), PrefabPtr) && PrefabPtr)
		? *PrefabPtr
		: MakeShared<FJsonObject>();
	FString PrefabUrl;
	PrefabObj->TryGetStringField(TEXT("url"), PrefabUrl);

	IAssetRegistry& AssetRegistry = FModuleManager::LoadModuleChecked<FAssetRegistryModule>(TEXT("AssetRegistry")).Get();
	TArray<TSharedPtr<FJsonValue>> ImagesOut;
	const TArray<TSharedPtr<FJsonValue>>* ImagesArr = nullptr;
	if (Manifest->TryGetArrayField(TEXT("images"), ImagesArr) && ImagesArr)
	{
		for (const TSharedPtr<FJsonValue>& Val : *ImagesArr)
		{
			const TSharedPtr<FJsonObject> ImgObj = Val->AsObject();
			if (!ImgObj.IsValid()) continue;

			FString TexPkgPath;
			if (!ImgObj->TryGetStringField(TEXT("uuid"), TexPkgPath) || TexPkgPath.IsEmpty())
			{
				ImgObj->TryGetStringField(TEXT("url"), TexPkgPath);
			}

			TArray<TSharedPtr<FJsonValue>> OtherUsers;
			if (!TexPkgPath.IsEmpty())
			{
				TArray<FName> Referencers;
				AssetRegistry.GetReferencers(FName(*TexPkgPath), Referencers, UE::AssetRegistry::EDependencyCategory::Package);
				for (const FName& RefPkg : Referencers)
				{
					const FString RefStr = RefPkg.ToString();
					if (!RefStr.Equals(PrefabUrl, ESearchCase::IgnoreCase) && RefStr.StartsWith(TEXT("/Game/")))
					{
						OtherUsers.Add(MakeShared<FJsonValueString>(RefStr));
					}
				}
			}
			ImgObj->SetArrayField(TEXT("otherUsers"), OtherUsers);
			ImagesOut.Add(MakeShared<FJsonValueObject>(ImgObj));
		}
	}

	IFileManager::Get().DeleteDirectory(*TempDir, false, true);

	TSharedRef<FJsonObject> Report = MakeShared<FJsonObject>();
	Report->SetObjectField(TEXT("prefab"), PrefabObj);
	Report->SetArrayField(TEXT("images"), ImagesOut);
	const TSharedPtr<FJsonObject>* StatsPtr = nullptr;
	if (Manifest->TryGetObjectField(TEXT("stats"), StatsPtr) && StatsPtr && StatsPtr->IsValid())
	{
		Report->SetObjectField(TEXT("stats"), *StatsPtr);
	}
	const TArray<TSharedPtr<FJsonValue>>* WarnPtr = nullptr;
	if (Manifest->TryGetArrayField(TEXT("warnings"), WarnPtr) && WarnPtr)
	{
		Report->SetArrayField(TEXT("warnings"), *WarnPtr);
	}
	return Report;
}

TSharedPtr<FJsonObject> FAssetCleanUmgSkin::ApplySkinPsd(const FString& PsdOrZipPath, FString& OutError)
{
	const FString TempDir = FPaths::Combine(
		FPaths::ProjectSavedDir(),
		TEXT("AssetClean"),
		TEXT("Temp"),
		FString::Printf(TEXT("skinapply-%s"), *FGuid::NewGuid().ToString(EGuidFormats::Digits)));
	IFileManager::Get().MakeDirectory(*TempDir, true);

	TSharedPtr<FJsonObject> Packed = PackOrExtractSkinInput(PsdOrZipPath, TempDir, OutError);
	if (!Packed.IsValid())
	{
		IFileManager::Get().DeleteDirectory(*TempDir, false, true);
		return nullptr;
	}

	FString SkinDir = TempDir;
	Packed->TryGetStringField(TEXT("skinDir"), SkinDir);
	const TSharedPtr<FJsonObject>* ManifestPtr = nullptr;
	TSharedPtr<FJsonObject> Manifest = (Packed->TryGetObjectField(TEXT("manifest"), ManifestPtr) && ManifestPtr)
		? *ManifestPtr
		: MakeShared<FJsonObject>();

	const TArray<TSharedPtr<FJsonValue>>* ImagesArr = nullptr;
	if (!Manifest->TryGetArrayField(TEXT("images"), ImagesArr) || !ImagesArr || ImagesArr->Num() == 0)
	{
		IFileManager::Get().DeleteDirectory(*TempDir, false, true);
		TSharedRef<FJsonObject> EmptyRep = MakeShared<FJsonObject>();
		EmptyRep->SetStringField(TEXT("status"), TEXT("nothing-to-apply"));
		EmptyRep->SetArrayField(TEXT("images"), {});
		EmptyRep->SetArrayField(TEXT("errors"), {});
		return EmptyRep;
	}

	const FString Stamp = FDateTime::UtcNow().ToString(TEXT("%Y%m%d-%H%M%S"));
	const FString BackupDir = FPaths::ConvertRelativePathToFull(
		FPaths::Combine(FPaths::ProjectSavedDir(), TEXT("AssetClean"), TEXT("SkinBackup"), Stamp));
	const FString ReskinSourceDir = FPaths::ConvertRelativePathToFull(
		FPaths::Combine(FPaths::ProjectSavedDir(), TEXT("AssetClean"), TEXT("ReskinSources"), Stamp));

	TArray<TSharedPtr<FJsonValue>> Results;
	TArray<TSharedPtr<FJsonValue>> Errors;
	int32 AppliedCount = 0;

	for (const TSharedPtr<FJsonValue>& Val : *ImagesArr)
	{
		const TSharedPtr<FJsonObject> ImgObj = Val->AsObject();
		if (!ImgObj.IsValid()) continue;

		FString TexPkgPath, RelFile, SourceHash;
		if (!ImgObj->TryGetStringField(TEXT("uuid"), TexPkgPath) || TexPkgPath.IsEmpty())
		{
			ImgObj->TryGetStringField(TEXT("url"), TexPkgPath);
		}
		ImgObj->TryGetStringField(TEXT("file"), RelFile);
		ImgObj->TryGetStringField(TEXT("sourceHash"), SourceHash);

		if (!TexPkgPath.StartsWith(TEXT("/Game/")) || TexPkgPath.Contains(TEXT("..")))
		{
			Errors.Add(MakeShared<FJsonValueString>(FString::Printf(TEXT("拒绝写入非 /Game/ 工程纹理路径：%s"), *TexPkgPath)));
			continue;
		}

		FString NewPngSrc;
		if (!IsSafeSkinImageRel(SkinDir, RelFile, NewPngSrc))
		{
			Errors.Add(MakeShared<FJsonValueString>(FString::Printf(TEXT("换皮包源文件路径不合法：%s"), *RelFile)));
			continue;
		}

		const FString AssetName = FPaths::GetBaseFilename(TexPkgPath);
		const FString DestPkgDir = FPaths::GetPath(TexPkgPath);
		const FString TexObjPath = FString::Printf(TEXT("%s.%s"), *TexPkgPath, *AssetName);
		UTexture2D* ExistingTex = LoadObject<UTexture2D>(nullptr, *TexObjPath);
		if (!ExistingTex)
		{
			Errors.Add(MakeShared<FJsonValueString>(FString::Printf(TEXT("找不到目标 UTexture2D：%s"), *TexPkgPath)));
			continue;
		}

		if (!FPaths::FileExists(NewPngSrc))
		{
			Errors.Add(MakeShared<FJsonValueString>(FString::Printf(TEXT("换皮包中缺少图片：%s"), *RelFile)));
			continue;
		}

		// Back up current texture pixels before replacing
		IFileManager::Get().MakeDirectory(*BackupDir, true);
		const FString BackupFile = FPaths::Combine(BackupDir, AssetName + TEXT(".png"));
		int32 CurW = 0, CurH = 0;
		FString BackupErr;
		FAssetCleanUmgImporter::ExportTextureToPngFile(ExistingTex, BackupFile, CurW, CurH, BackupErr);

		// Check if externally modified since skin export (AUDIT-P1-18)
		if (!SourceHash.IsEmpty())
		{
			FString CurrentHash;
			if (!FPaths::FileExists(BackupFile) || !FAssetCleanPsdBridge::ComputeFileSha256(BackupFile, CurrentHash))
			{
				Errors.Add(MakeShared<FJsonValueString>(FString::Printf(TEXT("无法校验目标纹理 %s 的原始哈希（备份导出失败），为防误覆盖已跳过"), *TexPkgPath)));
				TSharedRef<FJsonObject> ErrRes = MakeShared<FJsonObject>();
				ErrRes->SetStringField(TEXT("uuid"), TexPkgPath);
				ErrRes->SetStringField(TEXT("path"), TexPkgPath);
				ErrRes->SetStringField(TEXT("status"), TEXT("error"));
				Results.Add(MakeShared<FJsonValueObject>(ErrRes));
				continue;
			}
			FString NextHash;
			if (FAssetCleanPsdBridge::ComputeFileSha256(NewPngSrc, NextHash) && CurrentHash.Equals(NextHash, ESearchCase::IgnoreCase))
			{
				TSharedRef<FJsonObject> UnchangedRes = MakeShared<FJsonObject>();
				UnchangedRes->SetStringField(TEXT("uuid"), TexPkgPath);
				UnchangedRes->SetStringField(TEXT("path"), TexPkgPath);
				UnchangedRes->SetStringField(TEXT("status"), TEXT("unchanged"));
				Results.Add(MakeShared<FJsonValueObject>(UnchangedRes));
				continue;
			}
			if (!CurrentHash.Equals(SourceHash, ESearchCase::IgnoreCase))
			{
				Errors.Add(MakeShared<FJsonValueString>(FString::Printf(TEXT("目标纹理 %s 在导出换皮模板后已被修改，已跳过覆盖"), *TexPkgPath)));
				TSharedRef<FJsonObject> ConflictRes = MakeShared<FJsonObject>();
				ConflictRes->SetStringField(TEXT("uuid"), TexPkgPath);
				ConflictRes->SetStringField(TEXT("path"), TexPkgPath);
				ConflictRes->SetStringField(TEXT("status"), TEXT("conflict"));
				Results.Add(MakeShared<FJsonValueObject>(ConflictRes));
				continue;
			}
		}

		// Copy new PNG to stable ReskinSources folder and re-import in-place preserving exact Unreal path & references
		IFileManager::Get().MakeDirectory(*ReskinSourceDir, true);
		const FString StableSrc = FPaths::Combine(ReskinSourceDir, AssetName + TEXT(".png"));
		IFileManager::Get().Copy(*StableSrc, *NewPngSrc, true);

		FString ReimportErr;
		UTexture2D* Updated = FAssetCleanUmgImporter::ImportOrReplaceUiTexture(StableSrc, DestPkgDir, AssetName, ReimportErr);
		if (!Updated)
		{
			Errors.Add(MakeShared<FJsonValueString>(ReimportErr));
			continue;
		}

		AppliedCount += 1;
		TSharedRef<FJsonObject> ItemRes = MakeShared<FJsonObject>();
		ItemRes->SetStringField(TEXT("uuid"), TexPkgPath);
		ItemRes->SetStringField(TEXT("path"), TexPkgPath);
		ItemRes->SetStringField(TEXT("backup"), BackupFile);
		ItemRes->SetStringField(TEXT("status"), TEXT("applied"));
		Results.Add(MakeShared<FJsonValueObject>(ItemRes));
	}

	IFileManager::Get().DeleteDirectory(*TempDir, false, true);

	TSharedRef<FJsonObject> Report = MakeShared<FJsonObject>();
	Report->SetStringField(TEXT("status"), Errors.Num() > 0 ? (AppliedCount > 0 ? TEXT("partial") : TEXT("failed")) : TEXT("applied"));
	Report->SetStringField(TEXT("backupDir"), BackupDir);
	Report->SetArrayField(TEXT("images"), Results);
	Report->SetArrayField(TEXT("errors"), Errors);
	return Report;
}
