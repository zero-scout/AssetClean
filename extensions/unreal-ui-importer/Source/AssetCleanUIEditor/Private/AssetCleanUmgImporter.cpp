#include "AssetCleanUmgImporter.h"
#include "AssetCleanCoreMath.h"
#include "AssetCleanManifestData.h"
#include "AssetCleanPsdBridge.h"

#include "AssetImportTask.h"
#include "AssetRegistry/AssetRegistryModule.h"
#include "AssetToolsModule.h"
#include "Blueprint/UserWidget.h"
#include "Blueprint/WidgetTree.h"
#include "Components/Button.h"
#include "Components/CanvasPanel.h"
#include "Components/CanvasPanelSlot.h"
#include "Components/Image.h"
#include "Components/PanelWidget.h"
#include "Components/TextBlock.h"
#include "Engine/Texture2D.h"
#include "HAL/FileManager.h"
#include "IAssetTools.h"
#include "IImageWrapper.h"
#include "IImageWrapperModule.h"
#include "Kismet2/BlueprintEditorUtils.h"
#include "Kismet2/KismetEditorUtilities.h"
#include "Misc/FileHelper.h"
#include "Misc/Guid.h"
#include "Misc/PackageName.h"
#include "Misc/Paths.h"
#include "Modules/ModuleManager.h"
#include "UObject/Package.h"
#include "UObject/SavePackage.h"
#include "WidgetBlueprint.h"
#include "WidgetBlueprintFactory.h"

namespace
{
FString ToFString(const std::string& S)
{
	return UTF8_TO_TCHAR(S.c_str());
}

std::string ToStdUtf8(const FString& S)
{
	FTCHARToUTF8 Conv(*S);
	return std::string(Conv.Get(), static_cast<size_t>(Conv.Length()));
}

FString MakeSafeUeId(const FString& Raw, const FString& Prefix, const FString& Seed)
{
	return ToFString(AssetCleanCore::MakeSafeUnrealIdentifier(ToStdUtf8(Raw), ToStdUtf8(Prefix), ToStdUtf8(Seed)));
}

FLinearColor ParseHexToLinear(const FString& Hex)
{
	const AssetCleanCore::FLinearColorData C = AssetCleanCore::ParseHexColorLinear(ToStdUtf8(Hex));
	return FLinearColor(static_cast<float>(C.R), static_cast<float>(C.G), static_cast<float>(C.B), static_cast<float>(C.A));
}

FString LinearToHexString(const FLinearColor& Color)
{
	AssetCleanCore::FLinearColorData C;
	C.R = Color.R;
	C.G = Color.G;
	C.B = Color.B;
	C.A = Color.A;
	return ToFString(AssetCleanCore::LinearColorToHex(C));
}

bool SaveAssetPackage(UPackage* Package, UObject* AssetObj, FString& OutError)
{
	if (!Package || !AssetObj)
	{
		OutError = TEXT("无效的 Package 或 Asset 对象");
		return false;
	}
	Package->MarkPackageDirty();
	const FString PackageFilename = FPackageName::LongPackageNameToFilename(
		Package->GetName(),
		FPackageName::GetAssetPackageExtension());
	IFileManager::Get().MakeDirectory(*FPaths::GetPath(PackageFilename), true);

	FSavePackageArgs SaveArgs;
	SaveArgs.TopLevelFlags = RF_Public | RF_Standalone;
	SaveArgs.Error = GError;
	SaveArgs.bWarnOfLongFilename = false;
	const bool bSaved = UPackage::SavePackage(Package, AssetObj, *PackageFilename, SaveArgs);
	if (!bSaved)
	{
		OutError = FString::Printf(TEXT("保存资产失败：%s"), *PackageFilename);
	}
	return bSaved;
}

FString FindUiirInPackageDir(const FString& RootDir)
{
	const TArray<FString> DirectCandidates = {
		FPaths::Combine(RootDir, TEXT("uiir.json")),
		FPaths::Combine(RootDir, TEXT(".assetclean"), TEXT("uiir.json")),
	};
	for (const FString& Candidate : DirectCandidates)
	{
		if (FPaths::FileExists(Candidate))
		{
			return Candidate;
		}
	}

	TArray<FString> Found;
	IFileManager::Get().FindFilesRecursive(Found, *RootDir, TEXT("uiir.json"), true, false);
	if (Found.Num() > 0)
	{
		return Found[0];
	}
	return FString();
}

bool IsAllowedPackageAssetRel(const FString& RelPath)
{
	FString Norm = RelPath.Replace(TEXT("\\"), TEXT("/")).TrimStartAndEnd();
	if (!Norm.StartsWith(TEXT("assets/")) || Norm.Contains(TEXT("..")) || Norm.Contains(TEXT(":")))
	{
		return false;
	}
	TArray<FString> Parts;
	Norm.ParseIntoArray(Parts, TEXT("/"), false);
	const bool bFontDir = Parts.Num() == 3 && Parts[1] == TEXT("fonts");
	if ((Parts.Num() != 2 && !bFontDir) || Parts.Last().IsEmpty() || Parts.Last().StartsWith(TEXT(".")))
	{
		return false;
	}
	return Parts.Last().EndsWith(TEXT(".png"), ESearchCase::IgnoreCase)
		|| Parts.Last().EndsWith(TEXT(".fnt"), ESearchCase::IgnoreCase);
}

FString FindSourceAssetFile(const FString& PkgRoot, const FString& RelPath, const FString& SafeProjName)
{
	const FString CleanRel = RelPath.Replace(TEXT("\\"), TEXT("/")).TrimStartAndEnd();
	if (!IsAllowedPackageAssetRel(CleanRel))
	{
		return FString();
	}
	FString FullPkgRoot = FPaths::ConvertRelativePathToFull(PkgRoot);
	FPaths::NormalizeDirectoryName(FullPkgRoot);
	const FString Leaf = FPaths::GetCleanFilename(CleanRel);

	const TArray<FString> Candidates = {
		FPaths::Combine(FullPkgRoot, CleanRel),
		FPaths::Combine(FullPkgRoot, TEXT("Content"), TEXT("AssetCleanUI"), SafeProjName, TEXT("Textures"), Leaf),
		FPaths::Combine(FullPkgRoot, TEXT("Textures"), Leaf),
		FPaths::Combine(FullPkgRoot, TEXT("assets"), Leaf),
	};
	for (const FString& Candidate : Candidates)
	{
		FString FullCandidate = FPaths::ConvertRelativePathToFull(Candidate);
		FPaths::NormalizeFilename(FullCandidate);
		if (FPaths::IsUnderDirectory(FullCandidate, FullPkgRoot) && FPaths::FileExists(FullCandidate))
		{
			return FullCandidate;
		}
	}

	TArray<FString> Found;
	IFileManager::Get().FindFilesRecursive(Found, *FullPkgRoot, *Leaf, true, false);
	for (const FString& FoundItem : Found)
	{
		FString FullFound = FPaths::ConvertRelativePathToFull(FoundItem);
		FPaths::NormalizeFilename(FullFound);
		if (FPaths::IsUnderDirectory(FullFound, FullPkgRoot))
		{
			return FullFound;
		}
	}
	return FString();
}

FSlateBrush BuildSlateBrush(UTexture2D* Texture, const FAssetCleanAssetRecord* AssetRec)
{
	FSlateBrush Brush;
	if (!Texture)
	{
		return Brush;
	}
	Brush.SetResourceObject(Texture);
	const int32 TexW = FMath::Max(1, Texture->GetSizeX());
	const int32 TexH = FMath::Max(1, Texture->GetSizeY());
	Brush.ImageSize = FVector2D(static_cast<float>(TexW), static_cast<float>(TexH));

	if (AssetRec && AssetRec->bHasSlice && AssetRec->Slice.HasAnySlice())
	{
		AssetCleanCore::FPixelSlice PixelSlice;
		PixelSlice.Left = AssetRec->Slice.Left;
		PixelSlice.Top = AssetRec->Slice.Top;
		PixelSlice.Right = AssetRec->Slice.Right;
		PixelSlice.Bottom = AssetRec->Slice.Bottom;
		const AssetCleanCore::FNormalizedMargin M = AssetCleanCore::NormalizeNineSliceMargin(PixelSlice, TexW, TexH);
		Brush.DrawAs = ESlateBrushDrawType::Box;
		Brush.Margin = FMargin(
			static_cast<float>(M.Left),
			static_cast<float>(M.Top),
			static_cast<float>(M.Right),
			static_cast<float>(M.Bottom));
	}
	else
	{
		Brush.DrawAs = ESlateBrushDrawType::Image;
	}
	return Brush;
}

void ApplyTextStyleToBlock(UTextBlock* TextBlock, const FString& TextValue, const TSharedPtr<FJsonObject>& StyleObj)
{
	if (!TextBlock)
	{
		return;
	}
	TextBlock->SetText(FText::FromString(TextValue));
	TextBlock->SetAutoWrapText(true);

	FSlateFontInfo FontInfo = TextBlock->GetFont();
	double FontSize = 24.0;
	FString ColorHex = TEXT("#ffffff");
	FString HAlign = TEXT("left");
	bool bBold = false;
	bool bItalic = false;

	if (StyleObj.IsValid())
	{
		StyleObj->TryGetNumberField(TEXT("fontSize"), FontSize);
		StyleObj->TryGetStringField(TEXT("color"), ColorHex);
		StyleObj->TryGetStringField(TEXT("horizontalAlign"), HAlign);
		StyleObj->TryGetBoolField(TEXT("bold"), bBold);
		StyleObj->TryGetBoolField(TEXT("italic"), bItalic);

		const TSharedPtr<FJsonObject>* OutlineObj = nullptr;
		if (StyleObj->TryGetObjectField(TEXT("outline"), OutlineObj) && OutlineObj && OutlineObj->IsValid())
		{
			double OutlineWidth = 0.0;
			FString OutlineColor = TEXT("#000000");
			(*OutlineObj)->TryGetNumberField(TEXT("width"), OutlineWidth);
			(*OutlineObj)->TryGetStringField(TEXT("color"), OutlineColor);
			if (OutlineWidth > 0.0)
			{
				FontInfo.OutlineSettings.OutlineSize = FMath::Max(1, FMath::RoundToInt(OutlineWidth));
				FontInfo.OutlineSettings.OutlineColor = ParseHexToLinear(OutlineColor);
			}
		}
		else
		{
			FontInfo.OutlineSettings.OutlineSize = 0;
		}

		const TSharedPtr<FJsonObject>* ShadowObj = nullptr;
		if (StyleObj->TryGetObjectField(TEXT("shadow"), ShadowObj) && ShadowObj && ShadowObj->IsValid())
		{
			double OffX = 0.0, OffY = 0.0;
			FString ShadowColor = TEXT("#00000080");
			(*ShadowObj)->TryGetNumberField(TEXT("offsetX"), OffX);
			(*ShadowObj)->TryGetNumberField(TEXT("offsetY"), OffY);
			(*ShadowObj)->TryGetStringField(TEXT("color"), ShadowColor);
			TextBlock->SetShadowOffset(FVector2D(static_cast<float>(OffX), static_cast<float>(OffY)));
			TextBlock->SetShadowColorAndOpacity(ParseHexToLinear(ShadowColor));
		}
		else
		{
			TextBlock->SetShadowOffset(FVector2D::ZeroVector);
		}
	}

	FontInfo.Size = FMath::Max(1, FMath::RoundToInt(FontSize));
	if (bBold && bItalic) FontInfo.TypefaceFontName = FName(TEXT("BoldItalic"));
	else if (bBold) FontInfo.TypefaceFontName = FName(TEXT("Bold"));
	else if (bItalic) FontInfo.TypefaceFontName = FName(TEXT("Italic"));
	else FontInfo.TypefaceFontName = FName(TEXT("Regular"));

	TextBlock->SetFont(FontInfo);
	TextBlock->SetColorAndOpacity(FSlateColor(ParseHexToLinear(ColorHex)));

	if (HAlign.Equals(TEXT("center"), ESearchCase::IgnoreCase))
	{
		TextBlock->SetJustification(ETextJustify::Center);
	}
	else if (HAlign.Equals(TEXT("right"), ESearchCase::IgnoreCase))
	{
		TextBlock->SetJustification(ETextJustify::Right);
	}
	else
	{
		TextBlock->SetJustification(ETextJustify::Left);
	}
}

bool ContainsUserDescendant(UWidget* Widget, const TSet<FName>& PrevManagedNames)
{
	if (!Widget)
	{
		return false;
	}
	if (!PrevManagedNames.Contains(Widget->GetFName()))
	{
		return true;
	}
	if (UPanelWidget* Panel = Cast<UPanelWidget>(Widget))
	{
		for (int32 i = 0; i < Panel->GetChildrenCount(); ++i)
		{
			if (ContainsUserDescendant(Panel->GetChildAt(i), PrevManagedNames))
			{
				return true;
			}
		}
	}
	return false;
}

struct FBuildContext
{
	UWidgetBlueprint* WidgetBP = nullptr;
	UWidgetTree* WidgetTree = nullptr;
	UAssetCleanManifestData* PrevManifest = nullptr;
	TMap<FString, UTexture2D*> TexturesById;
	TMap<FString, FAssetCleanAssetRecord> AssetRecordsById;
	TMap<FName, UWidget*> ExistingWidgetsByName;
	TSet<FName> PrevManagedNames;
	TSet<FName> ActiveManagedNames;
	TSet<FString> UsedWidgetNamesLower;
	TArray<FAssetCleanNodeRecord> NewNodeRecords;
	TArray<FString> Warnings;

	int32 NodesCreated = 0;
	int32 NodesUpdated = 0;
	int32 NodesRemoved = 0;
	int32 UserNodesPreserved = 0;

	void RegisterWidgetVariable(UWidget* Widget)
	{
#if WITH_EDITORONLY_DATA
		if (Widget && WidgetBP)
		{
			const FName Name = Widget->GetFName();
			if (!WidgetBP->WidgetVariableNameToGuidMap.Contains(Name))
			{
				WidgetBP->OnVariableAdded(Name);
			}
		}
#endif
	}

	FName AllocateUniqueWidgetName(const FString& BaseName)
	{
		FString Candidate = BaseName.Left(54);
		int32 Suffix = 2;
		while (UsedWidgetNamesLower.Contains(Candidate.ToLower())
			|| (ExistingWidgetsByName.Contains(FName(*Candidate)) && !PrevManagedNames.Contains(FName(*Candidate))))
		{
			Candidate = FString::Printf(TEXT("%s_%d"), *BaseName.Left(48), Suffix++);
		}
		UsedWidgetNamesLower.Add(Candidate.ToLower());
		return FName(*Candidate);
	}
};

UWidget* ApplyNodeRecursive(
	const TSharedPtr<FJsonObject>& UiNode,
	UCanvasPanel* ParentCanvas,
	const FVector2D& ParentAbsTopLeft,
	int32 ZOrder,
	bool bIsRoot,
	FBuildContext& Ctx)
{
	if (!UiNode.IsValid() || !Ctx.WidgetTree)
	{
		return nullptr;
	}

	FString NodeId, NodeName, Kind = TEXT("container");
	UiNode->TryGetStringField(TEXT("id"), NodeId);
	UiNode->TryGetStringField(TEXT("name"), NodeName);
	UiNode->TryGetStringField(TEXT("kind"), Kind);
	if (bIsRoot)
	{
		Kind = TEXT("container");
	}
	if (NodeName.IsEmpty())
	{
		NodeName = NodeId;
	}

	bool bVisible = true;
	UiNode->TryGetBoolField(TEXT("visible"), bVisible);
	double Opacity = 1.0;
	UiNode->TryGetNumberField(TEXT("opacity"), Opacity);
	Opacity = FMath::Clamp(Opacity, 0.0, 1.0);

	double Fx = 0.0, Fy = 0.0, Fw = 100.0, Fh = 100.0;
	const TSharedPtr<FJsonObject>* FrameObj = nullptr;
	if (UiNode->TryGetObjectField(TEXT("frame"), FrameObj) && FrameObj && FrameObj->IsValid())
	{
		(*FrameObj)->TryGetNumberField(TEXT("x"), Fx);
		(*FrameObj)->TryGetNumberField(TEXT("y"), Fy);
		(*FrameObj)->TryGetNumberField(TEXT("width"), Fw);
		(*FrameObj)->TryGetNumberField(TEXT("height"), Fh);
	}

	UClass* ExpectedClass = UCanvasPanel::StaticClass();
	FString Prefix = TEXT("Panel");
	if (Kind == TEXT("image"))
	{
		ExpectedClass = UImage::StaticClass();
		Prefix = TEXT("Img");
	}
	else if (Kind == TEXT("text"))
	{
		ExpectedClass = UTextBlock::StaticClass();
		Prefix = TEXT("Txt");
	}
	else if (Kind == TEXT("button"))
	{
		ExpectedClass = UButton::StaticClass();
		Prefix = TEXT("Btn");
	}

	const FAssetCleanNodeRecord* PrevRec = Ctx.PrevManifest ? Ctx.PrevManifest->FindNodeById(NodeId) : nullptr;
	UWidget* Widget = nullptr;
	if (bIsRoot && Ctx.WidgetTree->RootWidget && Ctx.WidgetTree->RootWidget->IsA(UCanvasPanel::StaticClass()))
	{
		Widget = Ctx.WidgetTree->RootWidget;
	}
	else if (PrevRec && !PrevRec->WidgetName.IsNone())
	{
		if (UWidget** Found = Ctx.ExistingWidgetsByName.Find(PrevRec->WidgetName))
		{
			if (*Found && (*Found)->GetClass() == ExpectedClass)
			{
				Widget = *Found;
			}
		}
	}

	if (!Widget)
	{
		const FString BaseName = bIsRoot ? TEXT("Canvas_Root") : MakeSafeUeId(NodeName, Prefix, NodeId);
		const FName NewFName = Ctx.AllocateUniqueWidgetName(BaseName);
		Widget = Ctx.WidgetTree->ConstructWidget<UWidget>(ExpectedClass, NewFName);
		Ctx.RegisterWidgetVariable(Widget);
		if (bIsRoot)
		{
			Ctx.WidgetTree->RootWidget = Widget;
		}
		Ctx.NodesCreated += 1;
	}
	else
	{
		Ctx.UsedWidgetNamesLower.Add(Widget->GetFName().ToString().ToLower());
		Ctx.NodesUpdated += 1;
	}

	Ctx.ActiveManagedNames.Add(Widget->GetFName());

	// Attach to ParentCanvas (preserving existing slot if already attached to the same parent)
	if (!bIsRoot && ParentCanvas)
	{
		if (Widget->GetParent() != ParentCanvas)
		{
			Widget->RemoveFromParent();
			ParentCanvas->AddChildToCanvas(Widget);
		}
		if (UCanvasPanelSlot* CanvasSlot = Cast<UCanvasPanelSlot>(Widget->Slot))
		{
			CanvasSlot->SetAnchors(FAnchors(0.f, 0.f, 0.f, 0.f));
			CanvasSlot->SetAlignment(FVector2D(0.f, 0.f));
			CanvasSlot->SetPosition(FVector2D(
				static_cast<float>(Fx - ParentAbsTopLeft.X),
				static_cast<float>(Fy - ParentAbsTopLeft.Y)));
			CanvasSlot->SetSize(FVector2D(static_cast<float>(Fw), static_cast<float>(Fh)));
			CanvasSlot->SetZOrder(ZOrder);
		}
	}

	Widget->SetRenderOpacity(static_cast<float>(Opacity));
	Widget->SetVisibility(bVisible
		? (Kind == TEXT("button") ? ESlateVisibility::Visible : ESlateVisibility::SelfHitTestInvisible)
		: ESlateVisibility::Collapsed);

	FString AssetId;
	UiNode->TryGetStringField(TEXT("assetId"), AssetId);

	FAssetCleanNodeRecord NewRec;
	NewRec.NodeId = NodeId;
	NewRec.WidgetName = Widget->GetFName();
	NewRec.OriginalName = NodeName;
	NewRec.Kind = Kind;
	NewRec.AssetId = AssetId;

	UCanvasPanel* ChildrenTargetCanvas = Cast<UCanvasPanel>(Widget);

	if (UImage* ImgWidget = Cast<UImage>(Widget))
	{
		if (!AssetId.IsEmpty())
		{
			UTexture2D** TexPtr = Ctx.TexturesById.Find(AssetId);
			const FAssetCleanAssetRecord* AssetRec = Ctx.AssetRecordsById.Find(AssetId);
			if (TexPtr && *TexPtr)
			{
				ImgWidget->SetBrush(BuildSlateBrush(*TexPtr, AssetRec));
			}
		}
	}
	else if (UTextBlock* TxtWidget = Cast<UTextBlock>(Widget))
	{
		FString TextVal;
		UiNode->TryGetStringField(TEXT("text"), TextVal);
		const TSharedPtr<FJsonObject>* StylePtr = nullptr;
		TSharedPtr<FJsonObject> StyleObj;
		if (UiNode->TryGetObjectField(TEXT("textStyle"), StylePtr) && StylePtr)
		{
			StyleObj = *StylePtr;
		}
		ApplyTextStyleToBlock(TxtWidget, TextVal, StyleObj);
	}
	else if (UButton* BtnWidget = Cast<UButton>(Widget))
	{
		FButtonStyle Style = BtnWidget->GetStyle();
		UTexture2D* NormalTex = nullptr;
		const FAssetCleanAssetRecord* NormalRec = nullptr;
		if (!AssetId.IsEmpty())
		{
			if (UTexture2D** Found = Ctx.TexturesById.Find(AssetId)) NormalTex = *Found;
			NormalRec = Ctx.AssetRecordsById.Find(AssetId);
		}

		FString HoverId, PressedId, DisabledId;
		const TSharedPtr<FJsonObject>* StatesPtr = nullptr;
		if (UiNode->TryGetObjectField(TEXT("buttonStates"), StatesPtr) && StatesPtr && StatesPtr->IsValid())
		{
			(*StatesPtr)->TryGetStringField(TEXT("hoverAssetId"), HoverId);
			(*StatesPtr)->TryGetStringField(TEXT("pressedAssetId"), PressedId);
			(*StatesPtr)->TryGetStringField(TEXT("disabledAssetId"), DisabledId);
		}

		auto ResolveBrush = [&](const FString& StateId) -> FSlateBrush {
			if (!StateId.IsEmpty())
			{
				if (UTexture2D** Tex = Ctx.TexturesById.Find(StateId))
				{
					return BuildSlateBrush(*Tex, Ctx.AssetRecordsById.Find(StateId));
				}
			}
			return NormalTex ? BuildSlateBrush(NormalTex, NormalRec) : FSlateBrush();
		};

		if (NormalTex || !HoverId.IsEmpty() || !PressedId.IsEmpty() || !DisabledId.IsEmpty())
		{
			Style.SetNormal(ResolveBrush(AssetId));
			Style.SetHovered(ResolveBrush(HoverId));
			Style.SetPressed(ResolveBrush(PressedId));
			Style.SetDisabled(ResolveBrush(DisabledId));
			BtnWidget->SetStyle(Style);
		}

		// Handle button text and/or nested children via an inner UCanvasPanel (since UButton accepts only 1 content slot)
		FString BtnText;
		const bool bHasText = UiNode->TryGetStringField(TEXT("text"), BtnText) && !BtnText.IsEmpty();
		const TArray<TSharedPtr<FJsonValue>>* ChildrenArr = nullptr;
		const bool bHasChildren = UiNode->TryGetArrayField(TEXT("children"), ChildrenArr) && ChildrenArr && ChildrenArr->Num() > 0;

		if (bHasText || bHasChildren)
		{
			UCanvasPanel* InnerCanvas = Cast<UCanvasPanel>(BtnWidget->GetContent());
			if (!InnerCanvas && PrevRec && !PrevRec->AuxContentCanvasName.IsNone())
			{
				if (UWidget** Found = Ctx.ExistingWidgetsByName.Find(PrevRec->AuxContentCanvasName))
				{
					InnerCanvas = Cast<UCanvasPanel>(*Found);
				}
			}
			if (!InnerCanvas)
			{
				const FName CanvasName = Ctx.AllocateUniqueWidgetName(Widget->GetFName().ToString() + TEXT("_Content"));
				InnerCanvas = Ctx.WidgetTree->ConstructWidget<UCanvasPanel>(UCanvasPanel::StaticClass(), CanvasName);
				Ctx.RegisterWidgetVariable(InnerCanvas);
				BtnWidget->SetContent(InnerCanvas);
			}
			else if (InnerCanvas->GetParent() != BtnWidget)
			{
				InnerCanvas->RemoveFromParent();
				BtnWidget->SetContent(InnerCanvas);
			}
			NewRec.AuxContentCanvasName = InnerCanvas->GetFName();
			Ctx.ActiveManagedNames.Add(InnerCanvas->GetFName());
			ChildrenTargetCanvas = InnerCanvas;

			if (bHasText)
			{
				UTextBlock* LabelWidget = nullptr;
				if (PrevRec && !PrevRec->AuxLabelName.IsNone())
				{
					if (UWidget** Found = Ctx.ExistingWidgetsByName.Find(PrevRec->AuxLabelName))
					{
						LabelWidget = Cast<UTextBlock>(*Found);
					}
				}
				if (!LabelWidget)
				{
					const FName LabelName = Ctx.AllocateUniqueWidgetName(Widget->GetFName().ToString() + TEXT("_Label"));
					LabelWidget = Ctx.WidgetTree->ConstructWidget<UTextBlock>(UTextBlock::StaticClass(), LabelName);
					Ctx.RegisterWidgetVariable(LabelWidget);
				}
				if (LabelWidget->GetParent() != InnerCanvas)
				{
					LabelWidget->RemoveFromParent();
					InnerCanvas->AddChildToCanvas(LabelWidget);
				}
				if (UCanvasPanelSlot* LabelSlot = Cast<UCanvasPanelSlot>(LabelWidget->Slot))
				{
					LabelSlot->SetAnchors(FAnchors(0.f, 0.f, 1.f, 1.f));
					LabelSlot->SetOffsets(FMargin(0.f, 0.f, 0.f, 0.f));
					LabelSlot->SetAlignment(FVector2D(0.f, 0.f));
					LabelSlot->SetZOrder(100);
				}
				const TSharedPtr<FJsonObject>* StylePtr = nullptr;
				TSharedPtr<FJsonObject> StyleObj;
				if (UiNode->TryGetObjectField(TEXT("textStyle"), StylePtr) && StylePtr)
				{
					StyleObj = *StylePtr;
				}
				ApplyTextStyleToBlock(LabelWidget, BtnText, StyleObj);
				LabelWidget->SetVisibility(ESlateVisibility::SelfHitTestInvisible);
				NewRec.AuxLabelName = LabelWidget->GetFName();
				Ctx.ActiveManagedNames.Add(LabelWidget->GetFName());
			}
		}
	}

	Ctx.NewNodeRecords.Add(NewRec);

	const TArray<TSharedPtr<FJsonValue>>* ChildrenPtr = nullptr;
	if (UiNode->TryGetArrayField(TEXT("children"), ChildrenPtr) && ChildrenPtr)
	{
		for (int32 i = 0; i < ChildrenPtr->Num(); ++i)
		{
			const TSharedPtr<FJsonObject> ChildObj = (*ChildrenPtr)[i]->AsObject();
			if (!ChildObj.IsValid())
			{
				continue;
			}
			// If a leaf widget (e.g. UImage) had UIIR children, attach them to ParentCanvas as siblings right above it
			UCanvasPanel* TargetParent = ChildrenTargetCanvas ? ChildrenTargetCanvas : ParentCanvas;
			const FVector2D TargetOrigin = ChildrenTargetCanvas ? FVector2D(Fx, Fy) : ParentAbsTopLeft;
			ApplyNodeRecursive(ChildObj, TargetParent, TargetOrigin, i, false, Ctx);
		}
	}

	return Widget;
}

} // namespace

bool FAssetCleanUmgImporter::ExportTextureToPngFile(
	UTexture2D* Texture,
	const FString& OutPngPath,
	int32& OutWidth,
	int32& OutHeight,
	FString& OutError)
{
	OutWidth = 0;
	OutHeight = 0;
	if (!Texture)
	{
		OutError = TEXT("空纹理对象");
		return false;
	}

	TArray64<uint8> RawData;
	if (!Texture->Source.IsValid() || !Texture->Source.GetMipData(RawData, 0))
	{
		OutError = FString::Printf(TEXT("无法读取纹理源像素：%s"), *Texture->GetPathName());
		return false;
	}

	const int32 W = Texture->Source.GetSizeX();
	const int32 H = Texture->Source.GetSizeY();
	const ETextureSourceFormat Format = Texture->Source.GetFormat();

	TArray<uint8> RgbaBytes;
	ERGBFormat WrapperFormat = ERGBFormat::BGRA;
	const void* SrcPtr = RawData.GetData();
	int64 SrcSize = RawData.Num();

	if (Format == TSF_BGRA8)
	{
		WrapperFormat = ERGBFormat::BGRA;
	}
	else if (Format == TSF_RGBA16)
	{
		WrapperFormat = ERGBFormat::RGBA;
		const int64 PixelCount = static_cast<int64>(W) * static_cast<int64>(H);
		RgbaBytes.SetNumUninitialized(static_cast<int32>(PixelCount * 4));
		const uint16* Src16 = reinterpret_cast<const uint16*>(RawData.GetData());
		for (int64 i = 0; i < PixelCount * 4; ++i)
		{
			RgbaBytes[static_cast<int32>(i)] = static_cast<uint8>(Src16[i] >> 8);
		}
		SrcPtr = RgbaBytes.GetData();
		SrcSize = RgbaBytes.Num();
	}
	else
	{
		OutError = FString::Printf(TEXT("暂不支持导出该纹理源格式（%d）：%s"), static_cast<int32>(Format), *Texture->GetPathName());
		return false;
	}

	IImageWrapperModule& ImageWrapperModule = FModuleManager::LoadModuleChecked<IImageWrapperModule>(FName("ImageWrapper"));
	TSharedPtr<IImageWrapper> ImageWrapper = ImageWrapperModule.CreateImageWrapper(EImageFormat::PNG);
	if (!ImageWrapper.IsValid() || !ImageWrapper->SetRaw(SrcPtr, SrcSize, W, H, WrapperFormat, 8))
	{
		OutError = FString::Printf(TEXT("PNG 编码失败：%s"), *Texture->GetPathName());
		return false;
	}

	const TArray64<uint8>& PngData = ImageWrapper->GetCompressed(0);
	IFileManager::Get().MakeDirectory(*FPaths::GetPath(OutPngPath), true);
	if (!FFileHelper::SaveArrayToFile(PngData, *OutPngPath))
	{
		OutError = FString::Printf(TEXT("写入 PNG 文件失败：%s"), *OutPngPath);
		return false;
	}
	OutWidth = W;
	OutHeight = H;
	return true;
}

UTexture2D* FAssetCleanUmgImporter::ImportOrReplaceUiTexture(
	const FString& SourcePngPath,
	const FString& DestinationPackagePath,
	const FString& AssetName,
	FString& OutError)
{
	const FString FullPng = FPaths::ConvertRelativePathToFull(SourcePngPath);
	if (!FPaths::FileExists(FullPng))
	{
		OutError = FString::Printf(TEXT("找不到源贴图：%s"), *FullPng);
		return nullptr;
	}

	UAssetImportTask* Task = NewObject<UAssetImportTask>();
	Task->AddToRoot();
	Task->Filename = FullPng;
	Task->DestinationPath = DestinationPackagePath;
	Task->DestinationName = AssetName;
	Task->bReplaceExisting = true;
	Task->bAutomated = true;
	Task->bSave = true;

	IAssetTools& AssetTools = FModuleManager::LoadModuleChecked<FAssetToolsModule>(TEXT("AssetTools")).Get();
	AssetTools.ImportAssetTasks({ Task });

	UTexture2D* Texture = nullptr;
	if (Task->ImportedObjectPaths.Num() > 0)
	{
		Texture = LoadObject<UTexture2D>(nullptr, *Task->ImportedObjectPaths[0]);
	}
	if (!Texture)
	{
		const FString ObjectPath = FString::Printf(TEXT("%s/%s.%s"), *DestinationPackagePath, *AssetName, *AssetName);
		Texture = LoadObject<UTexture2D>(nullptr, *ObjectPath);
	}
	Task->RemoveFromRoot();

	if (!Texture)
	{
		OutError = FString::Printf(TEXT("导入 UTexture2D 失败：%s -> %s/%s"), *FullPng, *DestinationPackagePath, *AssetName);
		return nullptr;
	}

	Texture->LODGroup = TEXTUREGROUP_UI;
	Texture->MipGenSettings = TMGS_NoMipmaps;
	// TC_EditorIcon is Unreal's uncompressed RGBA8 UI texture compression setting (UserInterface2D)
	Texture->CompressionSettings = TC_EditorIcon;
	Texture->SRGB = true;
	Texture->UpdateResource();

	FString SaveErr;
	SaveAssetPackage(Texture->GetOutermost(), Texture, SaveErr);
	return Texture;
}

TSharedPtr<FJsonObject> FAssetCleanUmgImporter::PreviewPsd(const FString& PsdPath, const FAssetCleanPsdOptions& Options, FString& OutError)
{
	TArray<FString> Args = {
		TEXT("preview-psd"),
		TEXT("--psd"),
		FPaths::ConvertRelativePathToFull(PsdPath),
		TEXT("--limit"),
		FString::FromInt(FMath::Max(1, Options.LayerLimit)),
	};
	if (!Options.ProjectName.IsEmpty())
	{
		Args.Add(TEXT("--name"));
		Args.Add(Options.ProjectName);
	}
	if (Options.bKeepHidden)
	{
		Args.Add(TEXT("--keep-hidden"));
	}
	if (!Options.bUseRulesFile)
	{
		Args.Add(TEXT("--no-rules"));
	}
	else if (!Options.RulesFile.IsEmpty())
	{
		Args.Add(TEXT("--rules"));
		Args.Add(FPaths::ConvertRelativePathToFull(Options.RulesFile));
	}

	FString TmpLayerNames;
	if (Options.LayerNames.IsValid() && Options.LayerNames->Values.Num() > 0)
	{
		TmpLayerNames = FPaths::Combine(
			FPaths::ProjectSavedDir(),
			TEXT("AssetClean"),
			TEXT("Temp"),
			FString::Printf(TEXT("layers-%s.json"), *FGuid::NewGuid().ToString(EGuidFormats::Digits)));
		IFileManager::Get().MakeDirectory(*FPaths::GetPath(TmpLayerNames), true);
		FFileHelper::SaveStringToFile(
			FAssetCleanPsdBridge::SerializeJson(Options.LayerNames.ToSharedRef(), false),
			*TmpLayerNames,
			FFileHelper::EEncodingOptions::ForceUTF8WithoutBOM);
		Args.Add(TEXT("--layer-names-file"));
		Args.Add(TmpLayerNames);
	}

	TSharedPtr<FJsonObject> Result = FAssetCleanPsdBridge::RunBridge(Args, OutError);
	if (!TmpLayerNames.IsEmpty())
	{
		IFileManager::Get().Delete(*TmpLayerNames, false, true, true);
	}
	return Result;
}

TSharedPtr<FJsonObject> FAssetCleanUmgImporter::ImportPsd(const FString& PsdPath, const FAssetCleanPsdOptions& Options, FString& OutError)
{
	const FString TempPkgDir = FPaths::Combine(
		FPaths::ProjectSavedDir(),
		TEXT("AssetClean"),
		TEXT("Temp"),
		FString::Printf(TEXT("psd-%s"), *FGuid::NewGuid().ToString(EGuidFormats::Digits)));
	IFileManager::Get().MakeDirectory(*TempPkgDir, true);

	TArray<FString> Args = {
		TEXT("psd-to-package"),
		TEXT("--psd"),
		FPaths::ConvertRelativePathToFull(PsdPath),
		TEXT("--out-dir"),
		TempPkgDir,
	};
	if (!Options.ProjectName.IsEmpty())
	{
		Args.Add(TEXT("--name"));
		Args.Add(Options.ProjectName);
	}
	if (Options.bKeepHidden)
	{
		Args.Add(TEXT("--keep-hidden"));
	}
	if (!Options.bUseRulesFile)
	{
		Args.Add(TEXT("--no-rules"));
	}
	else if (!Options.RulesFile.IsEmpty())
	{
		Args.Add(TEXT("--rules"));
		Args.Add(FPaths::ConvertRelativePathToFull(Options.RulesFile));
	}

	FString TmpLayerNames;
	if (Options.LayerNames.IsValid() && Options.LayerNames->Values.Num() > 0)
	{
		TmpLayerNames = FPaths::Combine(TempPkgDir, TEXT("layer-names.json"));
		FFileHelper::SaveStringToFile(
			FAssetCleanPsdBridge::SerializeJson(Options.LayerNames.ToSharedRef(), false),
			*TmpLayerNames,
			FFileHelper::EEncodingOptions::ForceUTF8WithoutBOM);
		Args.Add(TEXT("--layer-names-file"));
		Args.Add(TmpLayerNames);
	}

	TSharedPtr<FJsonObject> BridgeRes = FAssetCleanPsdBridge::RunBridge(Args, OutError);
	if (!BridgeRes.IsValid())
	{
		IFileManager::Get().DeleteDirectory(*TempPkgDir, false, true);
		return nullptr;
	}

	TSharedPtr<FJsonObject> Report = ImportPackage(TempPkgDir, OutError);
	IFileManager::Get().DeleteDirectory(*TempPkgDir, false, true);
	if (Report.IsValid())
	{
		FString ResolvedPsd;
		if (BridgeRes->TryGetStringField(TEXT("psdPath"), ResolvedPsd))
		{
			Report->SetStringField(TEXT("psdPath"), ResolvedPsd);
		}
		const TSharedPtr<FJsonObject>* StatsObj = nullptr;
		if (BridgeRes->TryGetObjectField(TEXT("stats"), StatsObj) && StatsObj && StatsObj->IsValid())
		{
			Report->SetObjectField(TEXT("convertStats"), *StatsObj);
		}
	}
	return Report;
}

TSharedPtr<FJsonObject> FAssetCleanUmgImporter::ImportPackage(const FString& PackageDirOrZip, FString& OutError)
{
	const FString Resolved = FPaths::ConvertRelativePathToFull(PackageDirOrZip);
	const bool bIsFile = FPaths::FileExists(Resolved);
	const bool bIsDir = FPaths::DirectoryExists(Resolved);
	if (!bIsFile && !bIsDir)
	{
		OutError = FString::Printf(TEXT("找不到项目包路径：%s"), *Resolved);
		return nullptr;
	}

	FString PkgDir = Resolved;
	FString TempExtractDir;
	if (bIsFile && Resolved.EndsWith(TEXT(".zip"), ESearchCase::IgnoreCase))
	{
		TempExtractDir = FPaths::Combine(
			FPaths::ProjectSavedDir(),
			TEXT("AssetClean"),
			TEXT("Temp"),
			FString::Printf(TEXT("pkg-%s"), *FGuid::NewGuid().ToString(EGuidFormats::Digits)));
		if (!FAssetCleanPsdBridge::ExtractZipSafe(Resolved, TempExtractDir, OutError))
		{
			return nullptr;
		}
		PkgDir = TempExtractDir;
	}

	auto Cleanup = [&]() {
		if (!TempExtractDir.IsEmpty())
		{
			IFileManager::Get().DeleteDirectory(*TempExtractDir, false, true);
		}
	};

	const FString UiirFile = FindUiirInPackageDir(PkgDir);
	if (UiirFile.IsEmpty())
	{
		OutError = FString::Printf(TEXT("项目包中未找到 uiir.json：%s"), *PkgDir);
		Cleanup();
		return nullptr;
	}

	FString PkgRoot = FPaths::GetPath(UiirFile);
	if (FPaths::GetCleanFilename(PkgRoot).Equals(TEXT(".assetclean"), ESearchCase::IgnoreCase))
	{
		PkgRoot = FPaths::GetPath(PkgRoot);
	}

	FString UiirText;
	if (!FFileHelper::LoadFileToString(UiirText, *UiirFile))
	{
		OutError = FString::Printf(TEXT("读取 uiir.json 失败：%s"), *UiirFile);
		Cleanup();
		return nullptr;
	}

	TSharedPtr<FJsonObject> Uiir = FAssetCleanPsdBridge::ParseJsonObject(UiirText, OutError);
	if (!Uiir.IsValid())
	{
		Cleanup();
		return nullptr;
	}

	FString Format;
	if (!Uiir->TryGetStringField(TEXT("format"), Format) || Format != TEXT("cocos-ui-studio/uiir"))
	{
		OutError = TEXT("不支持的 uiir.json format 字段");
		Cleanup();
		return nullptr;
	}

	FString RawProjName = TEXT("AssetCleanUI");
	Uiir->TryGetStringField(TEXT("name"), RawProjName);
	const FString SafeProjName = MakeSafeUeId(RawProjName, TEXT(""), RawProjName);
	const FString WidgetAssetName = MakeSafeUeId(RawProjName, TEXT("WBP"), TEXT("wbp:") + RawProjName);
	const FString DestRootPkg = FString::Printf(TEXT("/Game/AssetCleanUI/%s"), *SafeProjName);
	const FString TexturesPkgPath = DestRootPkg + TEXT("/Textures");
	const FString WidgetPkgPath = FString::Printf(TEXT("%s/%s"), *DestRootPkg, *WidgetAssetName);
	const FString WidgetObjectPath = FString::Printf(TEXT("%s.%s"), *WidgetPkgPath, *WidgetAssetName);
	const FString MetaAssetName = FString::Printf(TEXT("DA_%s_AssetCleanMeta"), *SafeProjName);
	const FString MetaPkgPath = FString::Printf(TEXT("%s/%s"), *DestRootPkg, *MetaAssetName);
	const FString MetaObjectPath = FString::Printf(TEXT("%s.%s"), *MetaPkgPath, *MetaAssetName);

	double CanvasW = 1280.0, CanvasH = 720.0;
	FString BgColor = TEXT("#1f2937");
	const TSharedPtr<FJsonObject>* CanvasPtr = nullptr;
	if (Uiir->TryGetObjectField(TEXT("canvas"), CanvasPtr) && CanvasPtr && CanvasPtr->IsValid())
	{
		(*CanvasPtr)->TryGetNumberField(TEXT("width"), CanvasW);
		(*CanvasPtr)->TryGetNumberField(TEXT("height"), CanvasH);
		(*CanvasPtr)->TryGetStringField(TEXT("backgroundColor"), BgColor);
	}

	auto TryLoadExistingAsset = [](const FString& PkgPath, const FString& ObjPath, UClass* AssetClass) -> UObject* {
		if (UObject* InMem = StaticFindObject(AssetClass, nullptr, *ObjPath))
		{
			return InMem;
		}
		if (FPackageName::DoesPackageExist(PkgPath))
		{
			return StaticLoadObject(AssetClass, nullptr, *ObjPath);
		}
		return nullptr;
	};

	UAssetCleanManifestData* PrevManifest = Cast<UAssetCleanManifestData>(
		TryLoadExistingAsset(MetaPkgPath, MetaObjectPath, UAssetCleanManifestData::StaticClass()));
	UWidgetBlueprint* WidgetBP = Cast<UWidgetBlueprint>(
		TryLoadExistingAsset(WidgetPkgPath, WidgetObjectPath, UWidgetBlueprint::StaticClass()));
	const bool bIsUpdate = (WidgetBP != nullptr);

	TMap<FString, UTexture2D*> TexturesById;
	TMap<FString, FAssetCleanAssetRecord> AssetRecordsById;
	TArray<FAssetCleanAssetRecord> NewAssetRecords;
	TArray<TSharedPtr<FJsonValue>> AssetReports;
	TArray<FString> Warnings;

	TSet<FString> UsedTexNamesLower;
	const TArray<TSharedPtr<FJsonValue>>* AssetsPtr = nullptr;
	if (Uiir->TryGetArrayField(TEXT("assets"), AssetsPtr) && AssetsPtr)
	{
		for (const TSharedPtr<FJsonValue>& Val : *AssetsPtr)
		{
			const TSharedPtr<FJsonObject> AObj = Val->AsObject();
			if (!AObj.IsValid()) continue;

			FString AssetId, Kind = TEXT("image"), RelPath, FileName;
			AObj->TryGetStringField(TEXT("id"), AssetId);
			AObj->TryGetStringField(TEXT("kind"), Kind);
			AObj->TryGetStringField(TEXT("relativePath"), RelPath);
			AObj->TryGetStringField(TEXT("fileName"), FileName);
			if (!RelPath.IsEmpty() && !IsAllowedPackageAssetRel(RelPath))
			{
				OutError = FString::Printf(TEXT("项目包包含不安全的资源路径或后缀（仅允许 assets/ 与 assets/fonts/ 下的 .png 和 .fnt）：%s"), *RelPath);
				Cleanup();
				return nullptr;
			}
			if (Kind == TEXT("bitmap-font"))
			{
				Warnings.Add(FString::Printf(TEXT("位图字体「%s」在 UE UMG 中默认使用 UTextBlock 字体回退"), *FileName));
				continue;
			}
			if (AssetId.IsEmpty() || RelPath.IsEmpty()) continue;

			const FString SrcFile = FindSourceAssetFile(PkgRoot, RelPath, SafeProjName);
			if (SrcFile.IsEmpty() || !FPaths::FileExists(SrcFile))
			{
				Warnings.Add(FString::Printf(TEXT("找不到贴图文件：%s"), *RelPath));
				continue;
			}

			FString FileHash;
			FAssetCleanPsdBridge::ComputeFileSha256(SrcFile, FileHash);

			FString TexAssetName;
			if (PrevManifest)
			{
				if (const FAssetCleanAssetRecord* PrevA = PrevManifest->FindAssetById(AssetId))
				{
					TexAssetName = FPaths::GetBaseFilename(PrevA->TexturePackagePath);
				}
			}
			if (TexAssetName.IsEmpty())
			{
				FString BaseTex = MakeSafeUeId(FileName.IsEmpty() ? FPaths::GetCleanFilename(RelPath) : FileName, TEXT("T"), AssetId);
				TexAssetName = BaseTex;
				int32 Idx = 2;
				while (UsedTexNamesLower.Contains(TexAssetName.ToLower()))
				{
					TexAssetName = FString::Printf(TEXT("%s_%d"), *BaseTex.Left(48), Idx++);
				}
			}
			UsedTexNamesLower.Add(TexAssetName.ToLower());

			const FString TexPkg = FString::Printf(TEXT("%s/%s"), *TexturesPkgPath, *TexAssetName);
			const FString TexObjPath = FString::Printf(TEXT("%s.%s"), *TexPkg, *TexAssetName);

			UTexture2D* ExistingTex = Cast<UTexture2D>(
				TryLoadExistingAsset(TexPkg, TexObjPath, UTexture2D::StaticClass()));
			const FAssetCleanAssetRecord* PrevA = PrevManifest ? PrevManifest->FindAssetById(AssetId) : nullptr;
			const bool bHashUnchanged = (ExistingTex != nullptr && PrevA != nullptr && !FileHash.IsEmpty() && PrevA->ContentHash == FileHash);

			UTexture2D* Texture = ExistingTex;
			FString Status = TEXT("unchanged");
			if (!bHashUnchanged)
			{
				FString TexErr;
				Texture = ImportOrReplaceUiTexture(SrcFile, TexturesPkgPath, TexAssetName, TexErr);
				if (!Texture)
				{
					Warnings.Add(TexErr);
					continue;
				}
				Status = ExistingTex ? TEXT("updated") : TEXT("created");
			}

			FAssetCleanAssetRecord Rec;
			Rec.AssetId = AssetId;
			Rec.FileName = FileName.IsEmpty() ? FPaths::GetCleanFilename(RelPath) : FileName;
			Rec.RelativePath = RelPath;
			Rec.TexturePackagePath = TexPkg;
			Rec.ContentHash = FileHash;
			Rec.Width = Texture->GetSizeX();
			Rec.Height = Texture->GetSizeY();

			const TSharedPtr<FJsonObject>* SlicePtr = nullptr;
			if (AObj->TryGetObjectField(TEXT("slice"), SlicePtr) && SlicePtr && SlicePtr->IsValid())
			{
				double T = 0, R = 0, B = 0, L = 0;
				(*SlicePtr)->TryGetNumberField(TEXT("top"), T);
				(*SlicePtr)->TryGetNumberField(TEXT("right"), R);
				(*SlicePtr)->TryGetNumberField(TEXT("bottom"), B);
				(*SlicePtr)->TryGetNumberField(TEXT("left"), L);
				Rec.Slice.Top = FMath::Max(0, FMath::RoundToInt(T));
				Rec.Slice.Right = FMath::Max(0, FMath::RoundToInt(R));
				Rec.Slice.Bottom = FMath::Max(0, FMath::RoundToInt(B));
				Rec.Slice.Left = FMath::Max(0, FMath::RoundToInt(L));
				Rec.bHasSlice = Rec.Slice.HasAnySlice();
			}

			TexturesById.Add(AssetId, Texture);
			AssetRecordsById.Add(AssetId, Rec);
			NewAssetRecords.Add(Rec);

			TSharedRef<FJsonObject> ARep = MakeShared<FJsonObject>();
			ARep->SetStringField(TEXT("id"), AssetId);
			ARep->SetStringField(TEXT("path"), TexPkg);
			ARep->SetStringField(TEXT("status"), Status);
			AssetReports.Add(MakeShared<FJsonValueObject>(ARep));
		}
	}

	// Create or update UWidgetBlueprint
	if (!WidgetBP)
	{
		UWidgetBlueprintFactory* Factory = NewObject<UWidgetBlueprintFactory>();
		Factory->ParentClass = UUserWidget::StaticClass();
		IAssetTools& AssetTools = FModuleManager::LoadModuleChecked<FAssetToolsModule>(TEXT("AssetTools")).Get();
		UObject* Created = AssetTools.CreateAsset(WidgetAssetName, DestRootPkg, UWidgetBlueprint::StaticClass(), Factory);
		WidgetBP = Cast<UWidgetBlueprint>(Created);
		if (!WidgetBP)
		{
			OutError = FString::Printf(TEXT("创建 UWidgetBlueprint 失败：%s"), *WidgetPkgPath);
			Cleanup();
			return nullptr;
		}
	}

	if (!WidgetBP->WidgetTree)
	{
		WidgetBP->WidgetTree = NewObject<UWidgetTree>(WidgetBP, TEXT("WidgetTree"), RF_Transactional);
	}

	FBuildContext Ctx;
	Ctx.WidgetBP = WidgetBP;
	Ctx.WidgetTree = WidgetBP->WidgetTree;
	Ctx.PrevManifest = PrevManifest;
	Ctx.TexturesById = TexturesById;
	Ctx.AssetRecordsById = AssetRecordsById;
	Ctx.Warnings = Warnings;

	if (PrevManifest)
	{
		for (const FAssetCleanNodeRecord& Rec : PrevManifest->Nodes)
		{
			if (!Rec.WidgetName.IsNone()) Ctx.PrevManagedNames.Add(Rec.WidgetName);
			if (!Rec.AuxContentCanvasName.IsNone()) Ctx.PrevManagedNames.Add(Rec.AuxContentCanvasName);
			if (!Rec.AuxLabelName.IsNone()) Ctx.PrevManagedNames.Add(Rec.AuxLabelName);
		}
	}

	TArray<UWidget*> AllExisting;
	WidgetBP->WidgetTree->GetAllWidgets(AllExisting);
	for (UWidget* W : AllExisting)
	{
		if (W)
		{
			Ctx.ExistingWidgetsByName.Add(W->GetFName(), W);
		}
	}

	const TSharedPtr<FJsonObject>* RootNodePtr = nullptr;
	if (!Uiir->TryGetObjectField(TEXT("root"), RootNodePtr) || !RootNodePtr || !RootNodePtr->IsValid())
	{
		OutError = TEXT("uiir.json 缺少 root 节点");
		Cleanup();
		return nullptr;
	}

	ApplyNodeRecursive(*RootNodePtr, nullptr, FVector2D::ZeroVector, 0, true, Ctx);

	// Reconcile stale managed widgets vs user-added widgets on incremental update
	if (bIsUpdate)
	{
		TArray<UWidget*> PostWidgets;
		WidgetBP->WidgetTree->GetAllWidgets(PostWidgets);
		for (UWidget* W : PostWidgets)
		{
			if (!W || W == WidgetBP->WidgetTree->RootWidget) continue;
			const FName WName = W->GetFName();
			if (Ctx.ActiveManagedNames.Contains(WName)) continue;

			if (!Ctx.PrevManagedNames.Contains(WName))
			{
				// User manually added this widget inside Unreal Editor -> preserve intact!
				Ctx.UserNodesPreserved += 1;
				continue;
			}

			// Previously managed widget removed in new design: preserve if user placed custom children inside it
			if (ContainsUserDescendant(W, Ctx.PrevManagedNames))
			{
				Ctx.UserNodesPreserved += 1;
				Ctx.Warnings.Add(FString::Printf(TEXT("已移除的受控节点「%s」下包含用户手动添加的子控件，已保留"), *WName.ToString()));
				continue;
			}

#if WITH_EDITORONLY_DATA
			WidgetBP->OnVariableRemoved(WName);
#endif
			WidgetBP->WidgetTree->RemoveWidget(W);
			Ctx.NodesRemoved += 1;
		}
	}

	FBlueprintEditorUtils::MarkBlueprintAsStructurallyModified(WidgetBP);
	FKismetEditorUtilities::CompileBlueprint(WidgetBP);

#if WITH_EDITORONLY_DATA
	if (WidgetBP->GeneratedClass)
	{
		if (UUserWidget* CDO = Cast<UUserWidget>(WidgetBP->GeneratedClass->GetDefaultObject()))
		{
			CDO->DesignSizeMode = EDesignPreviewSizeMode::Custom;
			CDO->DesignTimeSize = FVector2D(static_cast<float>(CanvasW), static_cast<float>(CanvasH));
		}
	}
#endif

	if (!SaveAssetPackage(WidgetBP->GetOutermost(), WidgetBP, OutError))
	{
		Cleanup();
		return nullptr;
	}

	// Persist manifest DataAsset for future incremental re-imports & lossless reskin / reverse export
	UPackage* MetaPkg = CreatePackage(*MetaPkgPath);
	UAssetCleanManifestData* Manifest = PrevManifest;
	if (!Manifest)
	{
		Manifest = NewObject<UAssetCleanManifestData>(MetaPkg, *MetaAssetName, RF_Public | RF_Standalone);
		FAssetRegistryModule::AssetCreated(Manifest);
	}
	Manifest->ProjectName = RawProjName;
	Manifest->WidgetBlueprintPath = WidgetPkgPath;
	Manifest->CanvasSize = FIntPoint(FMath::RoundToInt(CanvasW), FMath::RoundToInt(CanvasH));
	Manifest->BackgroundColor = BgColor;
	Manifest->Nodes = Ctx.NewNodeRecords;
	Manifest->Assets = NewAssetRecords;
	FString MetaSaveErr;
	SaveAssetPackage(Manifest->GetOutermost(), Manifest, MetaSaveErr);

	Cleanup();

	TSharedRef<FJsonObject> PrefabObj = MakeShared<FJsonObject>();
	PrefabObj->SetStringField(TEXT("path"), WidgetPkgPath);
	PrefabObj->SetStringField(TEXT("objectPath"), WidgetObjectPath);
	PrefabObj->SetStringField(TEXT("guid"), WidgetPkgPath);
	PrefabObj->SetBoolField(TEXT("sameUuid"), true);

	TSharedRef<FJsonObject> CountersObj = MakeShared<FJsonObject>();
	CountersObj->SetNumberField(TEXT("nodesCreated"), Ctx.NodesCreated);
	CountersObj->SetNumberField(TEXT("nodesUpdated"), Ctx.NodesUpdated);
	CountersObj->SetNumberField(TEXT("nodesRemoved"), Ctx.NodesRemoved);
	CountersObj->SetNumberField(TEXT("userNodesPreserved"), Ctx.UserNodesPreserved);

	TArray<TSharedPtr<FJsonValue>> WarnArr;
	for (const FString& W : Ctx.Warnings)
	{
		WarnArr.Add(MakeShared<FJsonValueString>(W));
	}

	TSharedRef<FJsonObject> Report = MakeShared<FJsonObject>();
	Report->SetStringField(TEXT("status"), Ctx.Warnings.Num() > 0 ? TEXT("completed-with-warnings") : TEXT("completed"));
	Report->SetStringField(TEXT("mode"), bIsUpdate ? TEXT("update") : TEXT("create"));
	Report->SetStringField(TEXT("destinationRoot"), DestRootPkg);
	Report->SetObjectField(TEXT("prefab"), PrefabObj);
	Report->SetArrayField(TEXT("assets"), AssetReports);
	Report->SetObjectField(TEXT("counters"), CountersObj);
	Report->SetArrayField(TEXT("warnings"), WarnArr);
	return Report;
}

TSharedPtr<FJsonObject> FAssetCleanUmgImporter::ExportWidgetToStudio(
	const FString& WidgetAssetPath,
	const FString& OutputDir,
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
		OutError = FString::Printf(TEXT("找不到有效的 UWidgetBlueprint：%s"), *WidgetAssetPath);
		return nullptr;
	}

	const FString DestDir = FPaths::ConvertRelativePathToFull(OutputDir);
	const FString AssetsDir = FPaths::Combine(DestDir, TEXT("assets"));
	IFileManager::Get().MakeDirectory(*AssetsDir, true);

	int32 CanvasW = 1280;
	int32 CanvasH = 720;
	FString BgColor = TEXT("#1f2937");
#if WITH_EDITORONLY_DATA
	if (WidgetBP->GeneratedClass)
	{
		if (UUserWidget* CDO = Cast<UUserWidget>(WidgetBP->GeneratedClass->GetDefaultObject()))
		{
			if (CDO->DesignTimeSize.X > 1.f && CDO->DesignTimeSize.Y > 1.f)
			{
				CanvasW = FMath::RoundToInt(CDO->DesignTimeSize.X);
				CanvasH = FMath::RoundToInt(CDO->DesignTimeSize.Y);
			}
		}
	}
#endif

	TMap<FString, FString> AssetIdByTexPath;
	TArray<TSharedPtr<FJsonValue>> AssetsArr;
	int32 AssetCounter = 0;

	auto RegisterBrushTexture = [&](const FSlateBrush& Brush) -> FString {
		UTexture2D* Tex = Cast<UTexture2D>(Brush.GetResourceObject());
		if (!Tex) return FString();
		const FString TexPath = Tex->GetOutermost()->GetName();
		if (FString* Existing = AssetIdByTexPath.Find(TexPath))
		{
			return *Existing;
		}
		const FString AssetId = FString::Printf(TEXT("ue_tex_%d"), ++AssetCounter);
		const FString FileName = Tex->GetName() + TEXT(".png");
		const FString PngOut = FPaths::Combine(AssetsDir, FileName);
		int32 W = Tex->GetSizeX();
		int32 H = Tex->GetSizeY();
		FString ExportErr;
		ExportTextureToPngFile(Tex, PngOut, W, H, ExportErr);

		TSharedRef<FJsonObject> AObj = MakeShared<FJsonObject>();
		AObj->SetStringField(TEXT("id"), AssetId);
		AObj->SetStringField(TEXT("assetName"), Tex->GetName());
		AObj->SetStringField(TEXT("fileName"), FileName);
		AObj->SetStringField(TEXT("relativePath"), TEXT("assets/") + FileName);
		AObj->SetStringField(TEXT("packagePath"), TexPath);
		AObj->SetStringField(TEXT("mimeType"), TEXT("image/png"));
		AObj->SetStringField(TEXT("kind"), TEXT("image"));
		AObj->SetNumberField(TEXT("width"), W);
		AObj->SetNumberField(TEXT("height"), H);
		if (Brush.DrawAs == ESlateBrushDrawType::Box)
		{
			AssetCleanCore::FNormalizedMargin NM{ Brush.Margin.Left, Brush.Margin.Top, Brush.Margin.Right, Brush.Margin.Bottom };
			const AssetCleanCore::FPixelSlice Slice = AssetCleanCore::DenormalizeNineSliceMargin(NM, W, H);
			if (Slice.Left + Slice.Top + Slice.Right + Slice.Bottom > 0)
			{
				TSharedRef<FJsonObject> Sl = MakeShared<FJsonObject>();
				Sl->SetNumberField(TEXT("top"), Slice.Top);
				Sl->SetNumberField(TEXT("right"), Slice.Right);
				Sl->SetNumberField(TEXT("bottom"), Slice.Bottom);
				Sl->SetNumberField(TEXT("left"), Slice.Left);
				AObj->SetObjectField(TEXT("slice"), Sl);
			}
		}
		AssetsArr.Add(MakeShared<FJsonValueObject>(AObj));
		AssetIdByTexPath.Add(TexPath, AssetId);
		return AssetId;
	};

	TFunction<TSharedRef<FJsonObject>(UWidget*, const FVector2D&, bool, int32)> WalkWidget =
		[&](UWidget* Widget, const FVector2D& ParentAbs, bool bIsRoot, int32 ZOrder) -> TSharedRef<FJsonObject>
	{
		TSharedRef<FJsonObject> Obj = MakeShared<FJsonObject>();
		Obj->SetStringField(TEXT("id"), bIsRoot ? TEXT("root") : Widget->GetFName().ToString());
		Obj->SetStringField(TEXT("name"), Widget->GetName());
		Obj->SetStringField(TEXT("widgetName"), Widget->GetFName().ToString());

		double LocalX = 0, LocalY = 0, W = bIsRoot ? CanvasW : 100, H = bIsRoot ? CanvasH : 100;
		if (!bIsRoot)
		{
			if (UCanvasPanelSlot* Slot = Cast<UCanvasPanelSlot>(Widget->Slot))
			{
				const FVector2D Pos = Slot->GetPosition();
				const FVector2D Size = Slot->GetSize();
				LocalX = Pos.X;
				LocalY = Pos.Y;
				W = FMath::Max(0.0, static_cast<double>(Size.X));
				H = FMath::Max(0.0, static_cast<double>(Size.Y));
			}
		}
		const double AbsX = bIsRoot ? 0.0 : ParentAbs.X + LocalX;
		const double AbsY = bIsRoot ? 0.0 : ParentAbs.Y + LocalY;

		FString Kind = TEXT("container");
		FString WidgetClass = TEXT("CanvasPanel");
		if (!bIsRoot)
		{
			if (UImage* Img = Cast<UImage>(Widget))
			{
				Kind = TEXT("image");
				WidgetClass = TEXT("Image");
				const FString AId = RegisterBrushTexture(Img->GetBrush());
				if (!AId.IsEmpty()) Obj->SetStringField(TEXT("assetId"), AId);
			}
			else if (UTextBlock* Txt = Cast<UTextBlock>(Widget))
			{
				Kind = TEXT("text");
				WidgetClass = TEXT("TextBlock");
				TSharedRef<FJsonObject> Ts = MakeShared<FJsonObject>();
				Ts->SetStringField(TEXT("text"), Txt->GetText().ToString());
				Ts->SetNumberField(TEXT("fontSize"), Txt->GetFont().Size);
				Ts->SetStringField(TEXT("colorHex"), LinearToHexString(Txt->GetColorAndOpacity().GetSpecifiedColor()));
				Ts->SetStringField(TEXT("typeface"), Txt->GetFont().TypefaceFontName.ToString());
				ETextJustify::Type Just = ETextJustify::Left;
				if (const FByteProperty* JustProp = FindFProperty<FByteProperty>(UTextLayoutWidget::StaticClass(), TEXT("Justification")))
				{
					Just = static_cast<ETextJustify::Type>(JustProp->GetPropertyValue_InContainer(Txt));
				}
				else if (const FEnumProperty* EnumProp = FindFProperty<FEnumProperty>(UTextLayoutWidget::StaticClass(), TEXT("Justification")))
				{
					if (const FNumericProperty* Underlying = EnumProp->GetUnderlyingProperty())
					{
						Just = static_cast<ETextJustify::Type>(Underlying->GetSignedIntPropertyValue(EnumProp->ContainerPtrToValuePtr<void>(Txt)));
					}
				}
				Ts->SetStringField(TEXT("justification"),
					Just == ETextJustify::Center ? TEXT("Center") :
					Just == ETextJustify::Right ? TEXT("Right") : TEXT("Left"));
				Obj->SetObjectField(TEXT("textSpec"), Ts);
			}
			else if (UButton* Btn = Cast<UButton>(Widget))
			{
				Kind = TEXT("button");
				WidgetClass = TEXT("Button");
				const FButtonStyle& St = Btn->GetStyle();
				const FString NormalId = RegisterBrushTexture(St.Normal);
				const FString HoverId = RegisterBrushTexture(St.Hovered);
				const FString PressedId = RegisterBrushTexture(St.Pressed);
				const FString DisabledId = RegisterBrushTexture(St.Disabled);
				if (!NormalId.IsEmpty()) Obj->SetStringField(TEXT("assetId"), NormalId);

				TSharedRef<FJsonObject> Bs = MakeShared<FJsonObject>();
				auto MakeBrushRef = [](const FString& Id) {
					TSharedRef<FJsonObject> B = MakeShared<FJsonObject>();
					B->SetStringField(TEXT("assetId"), Id);
					return B;
				};
				if (!NormalId.IsEmpty()) Bs->SetObjectField(TEXT("normal"), MakeBrushRef(NormalId));
				if (!HoverId.IsEmpty()) Bs->SetObjectField(TEXT("hovered"), MakeBrushRef(HoverId));
				if (!PressedId.IsEmpty()) Bs->SetObjectField(TEXT("pressed"), MakeBrushRef(PressedId));
				if (!DisabledId.IsEmpty()) Bs->SetObjectField(TEXT("disabled"), MakeBrushRef(DisabledId));
				Obj->SetObjectField(TEXT("buttonStyle"), Bs);
			}
		}

		Obj->SetStringField(TEXT("kind"), Kind);
		Obj->SetStringField(TEXT("widgetClass"), WidgetClass);
		Obj->SetBoolField(TEXT("visible"), Widget->GetVisibility() != ESlateVisibility::Collapsed && Widget->GetVisibility() != ESlateVisibility::Hidden);
		Obj->SetNumberField(TEXT("renderOpacity"), Widget->GetRenderOpacity());

		TSharedRef<FJsonObject> FrameObj = MakeShared<FJsonObject>();
		FrameObj->SetNumberField(TEXT("x"), AbsX);
		FrameObj->SetNumberField(TEXT("y"), AbsY);
		FrameObj->SetNumberField(TEXT("width"), W);
		FrameObj->SetNumberField(TEXT("height"), H);
		Obj->SetObjectField(TEXT("frame"), FrameObj);

		TSharedRef<FJsonObject> SlotObj = MakeShared<FJsonObject>();
		SlotObj->SetNumberField(TEXT("left"), LocalX);
		SlotObj->SetNumberField(TEXT("top"), LocalY);
		SlotObj->SetNumberField(TEXT("width"), W);
		SlotObj->SetNumberField(TEXT("height"), H);
		SlotObj->SetNumberField(TEXT("zOrder"), ZOrder);
		Obj->SetObjectField(TEXT("slot"), SlotObj);

		TArray<TSharedPtr<FJsonValue>> ChildVals;
		if (UPanelWidget* Panel = Cast<UPanelWidget>(Widget))
		{
			for (int32 i = 0; i < Panel->GetChildrenCount(); ++i)
			{
				if (UWidget* Child = Panel->GetChildAt(i))
				{
					ChildVals.Add(MakeShared<FJsonValueObject>(WalkWidget(Child, FVector2D(AbsX, AbsY), false, i)));
				}
			}
		}
		Obj->SetArrayField(TEXT("children"), ChildVals);
		return Obj;
	};

	TSharedRef<FJsonObject> Spec = MakeShared<FJsonObject>();
	Spec->SetStringField(TEXT("format"), TEXT("assetclean/unreal-umg"));
	Spec->SetNumberField(TEXT("version"), 1);
	Spec->SetStringField(TEXT("engineMinVersion"), TEXT("5.3"));
	Spec->SetStringField(TEXT("projectName"), WidgetBP->GetName());
	Spec->SetStringField(TEXT("widgetName"), WidgetBP->GetName());
	Spec->SetStringField(TEXT("contentRoot"), FPaths::GetPath(WidgetBP->GetOutermost()->GetName()));

	TSharedRef<FJsonObject> CanvasObj = MakeShared<FJsonObject>();
	CanvasObj->SetNumberField(TEXT("width"), CanvasW);
	CanvasObj->SetNumberField(TEXT("height"), CanvasH);
	CanvasObj->SetStringField(TEXT("backgroundColor"), BgColor);
	Spec->SetObjectField(TEXT("canvas"), CanvasObj);
	TSharedRef<FJsonObject> RootSpec = WalkWidget(WidgetBP->WidgetTree->RootWidget, FVector2D::ZeroVector, true, 0);
	Spec->SetArrayField(TEXT("assets"), AssetsArr);
	Spec->SetObjectField(TEXT("root"), RootSpec);

	const FString SpecPath = FPaths::Combine(DestDir, TEXT("umg-spec.json"));
	FFileHelper::SaveStringToFile(
		FAssetCleanPsdBridge::SerializeJson(Spec, true) + TEXT("\n"),
		*SpecPath,
		FFileHelper::EEncodingOptions::ForceUTF8WithoutBOM);

	TSharedRef<FJsonObject> Result = MakeShared<FJsonObject>();
	Result->SetBoolField(TEXT("ok"), true);
	Result->SetStringField(TEXT("outputDir"), DestDir);
	Result->SetStringField(TEXT("umgSpecPath"), SpecPath);
	Result->SetNumberField(TEXT("assetCount"), AssetsArr.Num());
	return Result;
}
