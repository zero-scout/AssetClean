#pragma once

// Pure C++17 core math, hashing, naming, and MCP HTTP routing utilities.
// Zero Unreal Engine dependencies so the exact same implementation is compiled
// and unit-tested directly with MSVC/Clang as well as inside AssetCleanUIEditor.

#include <algorithm>
#include <array>
#include <cctype>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <map>
#include <string>
#include <vector>

namespace AssetCleanCore
{
struct FLinearColorData
{
	double R = 1.0;
	double G = 1.0;
	double B = 1.0;
	double A = 1.0;
};

struct FNormalizedMargin
{
	double Left = 0.0;
	double Top = 0.0;
	double Right = 0.0;
	double Bottom = 0.0;
};

struct FPixelSlice
{
	int Left = 0;
	int Top = 0;
	int Right = 0;
	int Bottom = 0;
};

inline uint32_t RotR32(uint32_t X, uint32_t N)
{
	return (X >> N) | (X << (32U - N));
}

inline std::array<uint8_t, 32> Sha256Bytes(const uint8_t* Data, size_t Len)
{
	static constexpr uint32_t K[64] = {
		0x428a2f98U, 0x71374491U, 0xb5c0fbcfU, 0xe9b5dba5U, 0x3956c25bU, 0x59f111f1U, 0x923f82a4U, 0xab1c5ed5U,
		0xd807aa98U, 0x12835b01U, 0x243185beU, 0x550c7dc3U, 0x72be5d74U, 0x80deb1feU, 0x9bdc06a7U, 0xc19bf174U,
		0xe49b69c1U, 0xefbe4786U, 0x0fc19dc6U, 0x240ca1ccU, 0x2de92c6fU, 0x4a7484aaU, 0x5cb0a9dcU, 0x76f988daU,
		0x983e5152U, 0xa831c66dU, 0xb00327c8U, 0xbf597fc7U, 0xc6e00bf3U, 0xd5a79147U, 0x06ca6351U, 0x14292967U,
		0x27b70a85U, 0x2e1b2138U, 0x4d2c6dfcU, 0x53380d13U, 0x650a7354U, 0x766a0abbU, 0x81c2c92eU, 0x92722c85U,
		0xa2bfe8a1U, 0xa81a664bU, 0xc24b8b70U, 0xc76c51a3U, 0xd192e819U, 0xd6990624U, 0xf40e3585U, 0x106aa070U,
		0x19a4c116U, 0x1e376c08U, 0x2748774cU, 0x34b0bcb5U, 0x391c0cb3U, 0x4ed8aa4aU, 0x5b9cca4fU, 0x682e6ff3U,
		0x748f82eeU, 0x78a5636fU, 0x84c87814U, 0x8cc70208U, 0x90befffaU, 0xa4506cebU, 0xbef9a3f7U, 0xc67178f2U
	};

	uint32_t H[8] = {
		0x6a09e667U, 0xbb67ae85U, 0x3c6ef372U, 0xa54ff53aU,
		0x510e527fU, 0x9b05688cU, 0x1f83d9abU, 0x5be0cd19U
	};

	const size_t TotalLen = ((Len + 9 + 63) / 64) * 64;
	std::vector<uint8_t> Padded(TotalLen, 0);
	if (Len > 0 && Data != nullptr)
	{
		std::memcpy(Padded.data(), Data, Len);
	}
	Padded[Len] = 0x80;
	const uint64_t BitLen = static_cast<uint64_t>(Len) * 8ULL;
	for (int i = 0; i < 8; ++i)
	{
		Padded[TotalLen - 1 - i] = static_cast<uint8_t>((BitLen >> (i * 8)) & 0xFFU);
	}

	uint32_t W[64];
	for (size_t Offset = 0; Offset < TotalLen; Offset += 64)
	{
		for (int i = 0; i < 16; ++i)
		{
			const size_t B = Offset + static_cast<size_t>(i) * 4;
			W[i] = (static_cast<uint32_t>(Padded[B]) << 24)
				| (static_cast<uint32_t>(Padded[B + 1]) << 16)
				| (static_cast<uint32_t>(Padded[B + 2]) << 8)
				| static_cast<uint32_t>(Padded[B + 3]);
		}
		for (int i = 16; i < 64; ++i)
		{
			const uint32_t S0 = RotR32(W[i - 15], 7) ^ RotR32(W[i - 15], 18) ^ (W[i - 15] >> 3);
			const uint32_t S1 = RotR32(W[i - 2], 17) ^ RotR32(W[i - 2], 19) ^ (W[i - 2] >> 10);
			W[i] = W[i - 16] + S0 + W[i - 7] + S1;
		}

		uint32_t a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
		for (int i = 0; i < 64; ++i)
		{
			const uint32_t S1 = RotR32(e, 6) ^ RotR32(e, 11) ^ RotR32(e, 25);
			const uint32_t Ch = (e & f) ^ ((~e) & g);
			const uint32_t Temp1 = h + S1 + Ch + K[i] + W[i];
			const uint32_t S0 = RotR32(a, 2) ^ RotR32(a, 13) ^ RotR32(a, 22);
			const uint32_t Maj = (a & b) ^ (a & c) ^ (b & c);
			const uint32_t Temp2 = S0 + Maj;

			h = g;
			g = f;
			f = e;
			e = d + Temp1;
			d = c;
			c = b;
			b = a;
			a = Temp1 + Temp2;
		}

		H[0] += a; H[1] += b; H[2] += c; H[3] += d;
		H[4] += e; H[5] += f; H[6] += g; H[7] += h;
	}

	std::array<uint8_t, 32> Out{};
	for (int i = 0; i < 8; ++i)
	{
		Out[i * 4 + 0] = static_cast<uint8_t>((H[i] >> 24) & 0xFFU);
		Out[i * 4 + 1] = static_cast<uint8_t>((H[i] >> 16) & 0xFFU);
		Out[i * 4 + 2] = static_cast<uint8_t>((H[i] >> 8) & 0xFFU);
		Out[i * 4 + 3] = static_cast<uint8_t>(H[i] & 0xFFU);
	}
	return Out;
}

inline std::string BytesToHexLower(const uint8_t* Data, size_t Len)
{
	static constexpr char HexChars[] = "0123456789abcdef";
	std::string Out;
	Out.reserve(Len * 2);
	for (size_t i = 0; i < Len; ++i)
	{
		Out.push_back(HexChars[(Data[i] >> 4) & 0x0F]);
		Out.push_back(HexChars[Data[i] & 0x0F]);
	}
	return Out;
}

inline std::string Sha256Hex(const uint8_t* Data, size_t Len)
{
	const auto Digest = Sha256Bytes(Data, Len);
	return BytesToHexLower(Digest.data(), Digest.size());
}

inline std::string Sha256Hex(const std::string& Text)
{
	return Sha256Hex(reinterpret_cast<const uint8_t*>(Text.data()), Text.size());
}

inline std::string NormalizeProjectPath(std::string RawPath, bool bCaseInsensitive)
{
	for (char& Ch : RawPath)
	{
		if (Ch == '\\')
		{
			Ch = '/';
		}
		else if (bCaseInsensitive && Ch >= 'A' && Ch <= 'Z')
		{
			Ch = static_cast<char>(Ch - 'A' + 'a');
		}
	}
	while (RawPath.size() > 1 && RawPath.back() == '/')
	{
		if (RawPath.size() == 3 && RawPath[1] == ':')
		{
			break;
		}
		RawPath.pop_back();
	}
	return RawPath;
}

inline std::string ComputeProjectIdentity(const std::string& ProjectPath, bool bWindowsCaseInsensitive = true)
{
	const std::string Norm = NormalizeProjectPath(ProjectPath, bWindowsCaseInsensitive);
	return Sha256Hex("assetclean-unreal-mcp:" + Norm).substr(0, 24);
}

inline int ComputeMcpPort(const std::string& Identity)
{
	if (Identity.size() < 8)
	{
		return 20000;
	}
	uint32_t Val = 0;
	for (int i = 0; i < 8; ++i)
	{
		char C = Identity[i];
		uint32_t Nibble = 0;
		if (C >= '0' && C <= '9') Nibble = static_cast<uint32_t>(C - '0');
		else if (C >= 'a' && C <= 'f') Nibble = 10U + static_cast<uint32_t>(C - 'a');
		else if (C >= 'A' && C <= 'F') Nibble = 10U + static_cast<uint32_t>(C - 'A');
		Val = (Val << 4) | Nibble;
	}
	return 20000 + static_cast<int>((Val & 0x7FFFFFFFU) % 10000U);
}

inline double SrgbChannelToLinear(double C)
{
	const double Clamped = std::max(0.0, std::min(1.0, C));
	return Clamped <= 0.04045 ? (Clamped / 12.92) : std::pow((Clamped + 0.055) / 1.055, 2.4);
}

inline double LinearChannelToSrgb(double C)
{
	const double Clamped = std::max(0.0, std::min(1.0, C));
	return Clamped <= 0.0031308 ? (Clamped * 12.92) : (1.055 * std::pow(Clamped, 1.0 / 2.4) - 0.055);
}

inline int HexDigitValue(char C)
{
	if (C >= '0' && C <= '9') return C - '0';
	if (C >= 'a' && C <= 'f') return 10 + (C - 'a');
	if (C >= 'A' && C <= 'F') return 10 + (C - 'A');
	return -1;
}

inline FLinearColorData ParseHexColorLinear(const std::string& Hex)
{
	std::string Clean = Hex;
	if (!Clean.empty() && Clean[0] == '#')
	{
		Clean.erase(0, 1);
	}
	if (Clean.size() != 6 && Clean.size() != 8)
	{
		return FLinearColorData{};
	}
	auto ByteAt = [&](size_t Pos, int& OutByte) -> bool {
		int Hi = HexDigitValue(Clean[Pos]);
		int Lo = HexDigitValue(Clean[Pos + 1]);
		if (Hi < 0 || Lo < 0) return false;
		OutByte = (Hi << 4) | Lo;
		return true;
	};
	int R = 255, G = 255, B = 255, A = 255;
	if (!ByteAt(0, R) || !ByteAt(2, G) || !ByteAt(4, B))
	{
		return FLinearColorData{};
	}
	if (Clean.size() == 8 && !ByteAt(6, A))
	{
		return FLinearColorData{};
	}
	FLinearColorData Out;
	Out.R = SrgbChannelToLinear(R / 255.0);
	Out.G = SrgbChannelToLinear(G / 255.0);
	Out.B = SrgbChannelToLinear(B / 255.0);
	Out.A = A / 255.0;
	return Out;
}

inline std::string LinearColorToHex(const FLinearColorData& Color)
{
	auto ToByte = [](double V) -> int {
		const double Clamped = std::max(0.0, std::min(1.0, V));
		return static_cast<int>(std::lround(Clamped * 255.0));
	};
	const int R = ToByte(LinearChannelToSrgb(Color.R));
	const int G = ToByte(LinearChannelToSrgb(Color.G));
	const int B = ToByte(LinearChannelToSrgb(Color.B));
	const int A = ToByte(Color.A);
	char Buf[16];
	if (A >= 255)
	{
		std::snprintf(Buf, sizeof(Buf), "#%02x%02x%02x", R, G, B);
	}
	else
	{
		std::snprintf(Buf, sizeof(Buf), "#%02x%02x%02x%02x", R, G, B, A);
	}
	return std::string(Buf);
}

inline FNormalizedMargin NormalizeNineSliceMargin(const FPixelSlice& Slice, int TexWidth, int TexHeight)
{
	const double W = static_cast<double>(std::max(1, TexWidth));
	const double H = static_cast<double>(std::max(1, TexHeight));
	double Left = std::max(0.0, std::min(0.49, Slice.Left / W));
	double Right = std::max(0.0, std::min(0.49, Slice.Right / W));
	double Top = std::max(0.0, std::min(0.49, Slice.Top / H));
	double Bottom = std::max(0.0, std::min(0.49, Slice.Bottom / H));
	if (Left + Right >= 0.99)
	{
		const double Scale = 0.98 / (Left + Right);
		Left *= Scale;
		Right *= Scale;
	}
	if (Top + Bottom >= 0.99)
	{
		const double Scale = 0.98 / (Top + Bottom);
		Top *= Scale;
		Bottom *= Scale;
	}
	return FNormalizedMargin{ Left, Top, Right, Bottom };
}

inline FPixelSlice DenormalizeNineSliceMargin(const FNormalizedMargin& Margin, int TexWidth, int TexHeight)
{
	const int W = std::max(1, TexWidth);
	const int H = std::max(1, TexHeight);
	int Left = std::max(0, static_cast<int>(std::lround(Margin.Left * W)));
	int Top = std::max(0, static_cast<int>(std::lround(Margin.Top * H)));
	int Right = std::max(0, static_cast<int>(std::lround(Margin.Right * W)));
	int Bottom = std::max(0, static_cast<int>(std::lround(Margin.Bottom * H)));
	if (Left + Right >= W)
	{
		const int MaxSide = std::max(0, (W - 1) / 2);
		Left = std::min(Left, MaxSide);
		Right = std::min(Right, MaxSide);
	}
	if (Top + Bottom >= H)
	{
		const int MaxSide = std::max(0, (H - 1) / 2);
		Top = std::min(Top, MaxSide);
		Bottom = std::min(Bottom, MaxSide);
	}
	return FPixelSlice{ Left, Top, Right, Bottom };
}

inline std::string MakeSafeUnrealIdentifier(const std::string& Raw, const std::string& Prefix, const std::string& FallbackSeed)
{
	// Strip last extension if present
	std::string Stem = Raw;
	const size_t SlashPos = Stem.find_last_of("/\\");
	if (SlashPos != std::string::npos)
	{
		Stem = Stem.substr(SlashPos + 1);
	}
	const size_t DotPos = Stem.find_last_of('.');
	if (DotPos != std::string::npos && DotPos > 0)
	{
		Stem = Stem.substr(0, DotPos);
	}

	std::string Ascii;
	bool bPrevUnderscore = false;
	int AlnumCount = 0;
	for (unsigned char Ch : Stem)
	{
		if ((Ch >= 'A' && Ch <= 'Z') || (Ch >= 'a' && Ch <= 'z') || (Ch >= '0' && Ch <= '9'))
		{
			Ascii.push_back(static_cast<char>(Ch));
			++AlnumCount;
			bPrevUnderscore = false;
		}
		else if (!bPrevUnderscore && !Ascii.empty())
		{
			Ascii.push_back('_');
			bPrevUnderscore = true;
		}
	}
	while (!Ascii.empty() && Ascii.back() == '_')
	{
		Ascii.pop_back();
	}

	if (AlnumCount >= 2)
	{
		if (Ascii.size() > 42)
		{
			Ascii.resize(42);
		}
		const bool bStartsWithDigit = !Ascii.empty() && (Ascii[0] >= '0' && Ascii[0] <= '9');
		const bool bHasPrefix = !Prefix.empty() && Ascii.size() > Prefix.size()
			&& Ascii.compare(0, Prefix.size(), Prefix) == 0 && Ascii[Prefix.size()] == '_';
		if (!Prefix.empty() && (bStartsWithDigit || !bHasPrefix))
		{
			return Prefix + "_" + Ascii;
		}
		return Ascii;
	}

	const std::string Hash = Sha256Hex("ue-id:" + FallbackSeed + ":" + Raw).substr(0, 8);
	return (Prefix.empty() ? std::string("AC") : Prefix) + "_" + Hash;
}

enum class EMcpRouteKind
{
	Rpc,
	Health,
	Tools,
	ForbiddenOrigin,
	ForbiddenHost,
	ProjectMismatch,
	NotFound,
	MethodNotAllowedSse,
	MethodNotAllowed,
};

inline bool IsAllowedLoopbackHost(const std::string& HostHeader, int ExpectedPort = 0)
{
	std::string Clean = HostHeader;
	while (!Clean.empty() && (Clean.front() == ' ' || Clean.front() == '\t')) Clean.erase(0, 1);
	while (!Clean.empty() && (Clean.back() == ' ' || Clean.back() == '\t')) Clean.pop_back();
	if (Clean.empty())
	{
		return true;
	}
	for (char& C : Clean)
	{
		C = static_cast<char>(std::tolower(static_cast<unsigned char>(C)));
	}
	if (Clean == "127.0.0.1" || Clean == "localhost" || Clean == "[::1]")
	{
		return true;
	}
	if (ExpectedPort > 0)
	{
		const std::string PortSuffix = ":" + std::to_string(ExpectedPort);
		return Clean == ("127.0.0.1" + PortSuffix)
			|| Clean == ("localhost" + PortSuffix)
			|| Clean == ("[::1]" + PortSuffix);
	}
	for (const char* Prefix : { "127.0.0.1:", "localhost:", "[::1]:" })
	{
		const std::string P(Prefix);
		if (Clean.rfind(P, 0) == 0 && Clean.size() > P.size())
		{
			bool bAllDigits = true;
			for (size_t i = P.size(); i < Clean.size(); ++i)
			{
				if (Clean[i] < '0' || Clean[i] > '9')
				{
					bAllDigits = false;
					break;
				}
			}
			if (bAllDigits) return true;
		}
	}
	return false;
}

struct FMcpRouteDecision
{
	EMcpRouteKind Kind = EMcpRouteKind::NotFound;
	int HttpStatus = 404;
	bool bScoped = false;
};

inline FMcpRouteDecision EvaluateMcpRoute(
	const std::string& Method,
	const std::string& Path,
	const std::string& OriginHeader,
	const std::string& Identity,
	const std::string& HostHeader = "",
	int ExpectedPort = 0)
{
	if (!OriginHeader.empty())
	{
		return FMcpRouteDecision{ EMcpRouteKind::ForbiddenOrigin, 403, false };
	}
	if (!IsAllowedLoopbackHost(HostHeader, ExpectedPort))
	{
		return FMcpRouteDecision{ EMcpRouteKind::ForbiddenHost, 403, false };
	}

	// Strip query string if present
	std::string CleanPath = Path;
	const size_t QPos = CleanPath.find('?');
	if (QPos != std::string::npos)
	{
		CleanPath.resize(QPos);
	}

	bool bScoped = false;
	EMcpRouteKind Target = EMcpRouteKind::NotFound;
	const std::string Prefix = "/mcp/project/" + Identity;

	if (CleanPath == "/" || CleanPath == "/mcp" || CleanPath == "/mcp/")
	{
		Target = EMcpRouteKind::Rpc;
	}
	else if (CleanPath == "/health")
	{
		Target = EMcpRouteKind::Health;
	}
	else if (CleanPath == "/tools")
	{
		Target = EMcpRouteKind::Tools;
	}
	else if (CleanPath == Prefix || CleanPath == Prefix + "/")
	{
		bScoped = true;
		Target = EMcpRouteKind::Rpc;
	}
	else if (CleanPath == Prefix + "/health")
	{
		bScoped = true;
		Target = EMcpRouteKind::Health;
	}
	else if (CleanPath == Prefix + "/tools")
	{
		bScoped = true;
		Target = EMcpRouteKind::Tools;
	}
	else if (CleanPath.rfind("/mcp/project/", 0) == 0)
	{
		return FMcpRouteDecision{ EMcpRouteKind::ProjectMismatch, 409, false };
	}
	else
	{
		return FMcpRouteDecision{ EMcpRouteKind::NotFound, 404, false };
	}

	if (Target == EMcpRouteKind::Health || Target == EMcpRouteKind::Tools)
	{
		if (Method == "GET")
		{
			return FMcpRouteDecision{ Target, 200, bScoped };
		}
		return FMcpRouteDecision{ EMcpRouteKind::MethodNotAllowed, 405, bScoped };
	}

	if (Method == "GET")
	{
		return FMcpRouteDecision{ EMcpRouteKind::MethodNotAllowedSse, 405, bScoped };
	}
	if (Method == "POST")
	{
		return FMcpRouteDecision{ EMcpRouteKind::Rpc, 200, bScoped };
	}
	return FMcpRouteDecision{ EMcpRouteKind::MethodNotAllowed, 405, bScoped };
}

struct FHttpParsedRequest
{
	bool bValid = false;
	std::string Method;
	std::string Path;
	std::map<std::string, std::string> HeadersLower;
	std::string Body;
};

inline FHttpParsedRequest ParseHttpRequestFrame(const std::string& Raw)
{
	FHttpParsedRequest Out;
	const size_t HeaderEnd = Raw.find("\r\n\r\n");
	if (HeaderEnd == std::string::npos)
	{
		return Out;
	}
	const std::string Head = Raw.substr(0, HeaderEnd);
	Out.Body = Raw.substr(HeaderEnd + 4);

	const size_t FirstLineEnd = Head.find("\r\n");
	const std::string ReqLine = FirstLineEnd == std::string::npos ? Head : Head.substr(0, FirstLineEnd);
	const size_t Sp1 = ReqLine.find(' ');
	const size_t Sp2 = Sp1 == std::string::npos ? std::string::npos : ReqLine.find(' ', Sp1 + 1);
	if (Sp1 == std::string::npos || Sp2 == std::string::npos)
	{
		return Out;
	}
	Out.Method = ReqLine.substr(0, Sp1);
	Out.Path = ReqLine.substr(Sp1 + 1, Sp2 - Sp1 - 1);

	size_t Pos = FirstLineEnd == std::string::npos ? Head.size() : FirstLineEnd + 2;
	while (Pos < Head.size())
	{
		size_t Next = Head.find("\r\n", Pos);
		if (Next == std::string::npos) Next = Head.size();
		const std::string Line = Head.substr(Pos, Next - Pos);
		const size_t Colon = Line.find(':');
		if (Colon != std::string::npos)
		{
			std::string Key = Line.substr(0, Colon);
			std::string Val = Line.substr(Colon + 1);
			for (char& C : Key)
			{
				C = static_cast<char>(std::tolower(static_cast<unsigned char>(C)));
			}
			while (!Val.empty() && (Val.front() == ' ' || Val.front() == '\t')) Val.erase(0, 1);
			while (!Val.empty() && (Val.back() == ' ' || Val.back() == '\t')) Val.pop_back();
			Out.HeadersLower[Key] = Val;
		}
		Pos = Next + 2;
	}
	Out.bValid = true;
	return Out;
}

} // namespace AssetCleanCore
