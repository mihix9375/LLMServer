#include <filesystem>
#include <fstream>
#include <iostream>
#include <stdexcept>
#include <string>
#include <vector>
#include <algorithm>
#ifdef _WIN32
#include <fcntl.h>
#include <io.h>
#include <windows.h>
#endif
namespace fs = std::filesystem;
constexpr std::size_t limit = 1024 * 1024;

static fs::path checked(const fs::path& root, const std::string& input) {
    const fs::path rel = fs::u8path(input);
    if (input.empty() || rel.is_absolute() || rel.has_root_name() || input.find('\\') != std::string::npos)
        throw std::runtime_error("Expected a relative path using / separators");
    fs::path current = root;
    for (const auto& part : rel) {
        if (part == ".." || part == "." || part.empty() || part.u8string().find(':') != std::string::npos)
            throw std::runtime_error("Unsafe path component");
        current /= part;
#ifdef _WIN32
        const auto attributes = GetFileAttributesW(current.c_str());
        if (attributes != INVALID_FILE_ATTRIBUTES && (attributes & FILE_ATTRIBUTE_REPARSE_POINT))
            throw std::runtime_error("Symlinks and junctions are not supported");
#endif
        std::error_code ec;
        const auto status = fs::symlink_status(current, ec);
        if (fs::is_symlink(status)) throw std::runtime_error("Symlinks are not supported");
        if (ec && ec != std::errc::no_such_file_or_directory) throw std::runtime_error("Cannot inspect path");
    }
    return current;
}
static std::string read_bounded(std::istream& in) {
    std::string out;
    char buffer[8192];
    while (in) {
        in.read(buffer, sizeof(buffer));
        out.append(buffer, static_cast<std::size_t>(in.gcount()));
        if (out.size() > limit) throw std::runtime_error("File exceeds 1 MiB");
    }
    if (in.bad()) throw std::runtime_error("Read failed");
    return out;
}
int main(int argc, char** argv) {
    try {
#ifdef _WIN32
        _setmode(_fileno(stdin), _O_BINARY);
        _setmode(_fileno(stdout), _O_BINARY);
#endif
        if (argc != 4) throw std::runtime_error("Usage: qwen-native read|write|list ROOT PATH");
        const auto root = fs::canonical(fs::u8path(argv[2]));
        if (!fs::is_directory(root)) throw std::runtime_error("ROOT must be a directory");
        const auto path = checked(root, argv[3]);
        const std::string action = argv[1];
        if (action == "write") {
            const auto data = read_bounded(std::cin);
            fs::create_directories(path.parent_path());
            std::ofstream out(path, std::ios::binary | std::ios::trunc);
            if (!out) throw std::runtime_error("Cannot open output");
            out.write(data.data(), static_cast<std::streamsize>(data.size()));
            out.close();
            if (!out) throw std::runtime_error("Write failed");
        } else if (action == "read") {
            if (!fs::is_regular_file(path)) throw std::runtime_error("Not a regular file");
            std::ifstream in(path, std::ios::binary);
            if (!in) throw std::runtime_error("Cannot open input");
            std::cout << read_bounded(in);
        } else if (action == "list") {
            std::vector<std::string> names;
            for (const auto& entry : fs::directory_iterator(path)) {
                if (names.size() >= 1000) throw std::runtime_error("Too many directory entries");
                if (!entry.is_symlink()) names.push_back(entry.path().filename().u8string());
            }
            std::sort(names.begin(), names.end());
            for (const auto& name : names) std::cout << name << '\n';
        } else throw std::runtime_error("Unknown operation");
        return 0;
    } catch (const std::exception& e) {
        std::cerr << e.what() << '\n';
        return 1;
    }
}
