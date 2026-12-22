<?php
namespace Kanboard\Plugin\LullGalaxy;

use Kanboard\Core\Plugin\Base;

class Plugin extends Base
{
    // Lull collects 'lull:screensavers' entries and loads the module in its overlay;
    // see Lull's docs/addon-contract.md. The galaxy needs nothing else from Kanboard.
    public function initialize(): void
    {
        $this->hook->on('lull:screensavers', fn () => [[
            'id' => 'galaxy',
            'name' => 'Galaxy',
            'module' => 'plugins/LullGalaxy/Assets/js/galaxy.js',
            'thumbnail' => 'plugins/LullGalaxy/Assets/img/thumb.png',
            'spec' => 'plugins/LullGalaxy/spec.json',
            'version' => $this->getPluginVersion(),
        ]]);
    }

    public function getPluginName(): string        { return 'LullGalaxy'; }
    public function getPluginDescription(): string { return t('A galaxy screensaver for Lull.'); }
    public function getPluginAuthor(): string      { return 'Carmelo Santana'; }
    public function getPluginVersion(): string     { return '0.1.0'; }
    public function getPluginHomepage(): string    { return 'https://github.com/carmelosantana/kanboard-lull-galaxy'; }
    public function getCompatibleVersion(): string { return '>=1.2.47'; }
}
