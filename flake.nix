{
  description = "Single 27B C++ and Node.js framework";
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
  outputs = { self, nixpkgs }:
    let
      system = "x86_64-linux";
      pkgs = nixpkgs.legacyPackages.${system};
    in {
      packages.${system} = {
        node = pkgs.nodejs_24;
        default = pkgs.nodejs_24;
      };
      devShells.${system}.default = pkgs.mkShell {
        packages = [ pkgs.nodejs_24 pkgs.cmake pkgs.gcc ];
      };
    };
}
