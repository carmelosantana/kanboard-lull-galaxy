<?php
namespace Kanboard\Plugin\LullGalaxy;

use Kanboard\Core\Plugin\Base;

class Plugin extends Base
{
    /** Seats of the 2026-12-22 trial: folder => [name, plays in rotation]. The judges gave the ones left out under 60. */
    private const ENTRIES = [
        'astra' => ['Astra', true],
        'fable' => ['Fable', true],
        'glm' => ['GLM', false],
        'muse' => ['Muse', false],
    ];

    // Lull collects 'lull:screensavers' entries and loads the module in its overlay;
    // see Lull's docs/addon-contract.md. The galaxy needs nothing else from Kanboard.
    public function initialize(): void
    {
        $this->hook->on('lull:screensavers', function (): array {
            $shared = ['collection' => 'galaxy', 'version' => $this->getPluginVersion()];
            $out = [[
                'id' => 'galaxy',
                'name' => 'Galaxy (Opus)',
                'module' => 'plugins/LullGalaxy/Assets/js/galaxy.js',
                'thumbnail' => 'plugins/LullGalaxy/Assets/img/thumb.png',
                'spec' => 'plugins/LullGalaxy/spec.json',
                'meta' => 'plugins/LullGalaxy/meta.json',
                'rotation' => true,
            ] + $shared];
            foreach (self::ENTRIES as $seat => [$name, $rotation]) {
                $dir = 'plugins/LullGalaxy/entries/'.$seat;
                $out[] = [
                    'id' => 'galaxy-'.$seat,
                    'name' => 'Galaxy ('.$name.')',
                    'module' => $dir.'/index.js',
                    'thumbnail' => $dir.'/thumb.webp',
                    'spec' => $dir.'/spec.json',
                    'meta' => $dir.'/meta.json',
                    'rotation' => $rotation,
                ] + $shared;
            }
            return $out;
        });
    }

    public function getPluginName(): string        { return 'LullGalaxy'; }
    public function getPluginDescription(): string { return t('A galaxy screensaver for Lull.'); }
    public function getPluginAuthor(): string      { return 'Carmelo Santana'; }
    public function getPluginVersion(): string     { return '0.1.0'; }
    public function getPluginHomepage(): string    { return 'https://github.com/carmelosantana/kanboard-lull-galaxy'; }
    public function getCompatibleVersion(): string { return '>=1.2.47'; }
}
