#pragma once

#include "CoreMinimal.h"
#include "Widgets/SCompoundWidget.h"

class SEditableTextBox;
class SMultiLineEditableTextBox;

class ASSETCLEANUIEDITOR_API SAssetCleanPanel : public SCompoundWidget
{
public:
	SLATE_BEGIN_ARGS(SAssetCleanPanel) {}
	SLATE_END_ARGS()

	void Construct(const FArguments& InArgs);

private:
	FReply OnImportPackageClicked();
	FReply OnImportPsdClicked();
	FReply OnExportToStudioClicked();
	FReply OnExportSkinClicked();
	FReply OnCheckSkinClicked();
	FReply OnApplySkinClicked();
	FReply OnToggleMcpClicked();
	FReply OnCopyMcpUrlClicked();
	FReply OnWriteClaudeConfigClicked();
	FReply OnWriteCursorConfigClicked();

	FText GetMcpStatusText() const;
	FText GetMcpUrlText() const;
	FText GetMcpButtonText() const;
	void AppendLog(const FString& Message);

	TSharedPtr<SEditableTextBox> WidgetPathBox;
	TSharedPtr<SMultiLineEditableTextBox> LogBox;
	FString LogHistory;
};
